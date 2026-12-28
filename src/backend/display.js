// display — the integration contract main.js drives: KMS multi-head + Vulkan +
// evdev, or a headless screen with no fds. Startup failures reject.

import { env } from 'rt:io'
import { open_drm, pick_mode, plane_modifiers } from './drm.js'
import { create_vulkan } from './vulkan.js'
import { create_renderer } from './vk/renderer.js'
import { open_input } from './evdev.js'
import { load_shim } from './shim.js'
import { open_nested } from './nested.js'
import { set_cursor, install_hardware_cursor, wrap_cursor_visibility } from './cursor.js'
import { flush_direct_queue, present_direct } from './direct.js'
import { open_vt } from './vt.js'
import { drain_drm } from './drm-drain.js'
import { present_wakeup } from '../server/present.js'
import { auto_layout, has_mode } from './layout.js'
import {
  choose_driven,
  list_card_paths,
  merge_outputs,
  namespaced_id,
  open_cards,
  pick_crtc,
  scope_cards,
  scope_of,
} from './outputs.js'
import { acquire_lease, lease_card_index, open_lease_card } from './lease.js'
import { open_logind_input } from '../seat/logind-bus.js'
import {
  install_aliases,
  sync_primary_flags,
  update_output_records,
} from './head-model.js'
import { clamp_pointer, relayout_screen } from './head-layout.js'
import { attach_head, merge_ops, release_scanout } from './head-scanout.js'
import {
  flush_prime_await,
  present_cpu,
  present_kms as kms_present,
  present_prime,
} from './kms-present.js'
import { kms_timeout } from './kms-timeout.js'
import { reacquired } from './kms-reacquire.js'
import { flush_head_renders } from './head-present.js'

export { resolve_flip_msc } from './kms-flip.js'
export { wait_renderer } from './render-wait.js'
export { readback_pending, compose_for_readback } from './kms-present.js'
export { kms_timeout } from './kms-timeout.js'
export { drain_drm, route_drm_event } from './drm-drain.js'

const NO_DEADLINE = Infinity
const FALLBACK_REFRESH = 60
const the_error = (error) => error

const vt_at = (state) => state?.backend?.vt ?? state?.backend?.display?.vt ?? null
const vt_allows = (vt) => typeof vt?.active !== 'function' || vt.active() === true

export const present_kms = (target) => (vt_allows(vt_at(target)) ? kms_present(target) : Promise.resolve(null))
const sync_wait = (target, now) => {
  const deadline = target.syncDeadline
  if (deadline === undefined) return NO_DEADLINE
  return Math.max(0, Math.floor(deadline - now))
}

const wait_until = (target, now) => Math.min(sync_wait(target, now), present_wakeup(target, now))

const tick_sync = (target, msc) => {
  target.syncTick?.(target, msc)
  return null
}

const apply_screen = (state, width, height, mmWidth, mmHeight) => {
  if (state?.screen !== undefined) {
    state.screen.width = width
    state.screen.height = height
    state.screen.mmWidth = mmWidth
    state.screen.mmHeight = mmHeight
  }
  const root = state?.resources?.get(state?.screen?.root)
  if (root !== undefined && root !== null) {
    root.width = width
    root.height = height
  }
  clamp_pointer(state)
}

const open_acquired_lease = async (config) => {
  const acquired = await acquire_lease(config)
  if (acquired instanceof Error) throw acquired
  const drm = await open_drm(acquired.path, { fd: acquired.fd, lease: true }).catch(the_error)
  if (drm instanceof Error) {
    await load_shim().then((shim) => shim.close(acquired.fd)).catch(the_error)
    throw drm
  }
  return [{
    index: lease_card_index(acquired.path),
    path: acquired.path,
    leased: true,
    leaseFd: acquired.fd,
    leaseId: acquired.leaseId,
    drm: { ...drm, leased: true },
  }]
}

const open_cards_for = async (config) => {
  if (Number.isInteger(config.leaseFd) && config.leaseFd >= 0) {
    const leased = await open_lease_card(config, open_drm)
    if (leased instanceof Error) throw leased
    return [leased]
  }
  if (config.leaseRequested === true) return open_acquired_lease(config)
  const paths = await list_card_paths({ preferred: config.card, allowed: config.cards })
  return open_cards(paths)
}

const headless_display = (config, state) => {
  const width = config.width ?? 1280
  const height = config.height ?? 800
  const mmWidth = config.mmWidth ?? Math.round((width * 25.4) / 96)
  const mmHeight = config.mmHeight ?? Math.round((height * 25.4) / 96)
  const refresh = config.refresh > 0 ? config.refresh : FALLBACK_REFRESH
  apply_screen(state, width, height, mmWidth, mmHeight)
  const mode = { name: 'headless', clock: 0, hdisplay: width, vdisplay: height, vrefresh: refresh, flags: 0 }
  const display = {
    width,
    height,
    mmWidth,
    mmHeight,
    outputs: [{
      name: 'headless-0', id: 0, crtc: 0, width, height, x: 0, y: 0,
      mmWidth, mmHeight, connected: true, primary: true, mode,
    }],
    poll_fds: [],
    poll_timeout: wait_until,
    drain: tick_sync,
    present: async () => null,
    close: async () => {},
  }
  state.backend = { ...(state.backend ?? {}), display, headless: true }
  set_cursor(state, 'default')
  return display
}

const wrap_hook = (hook, fallback, vt) =>
  typeof hook === 'function' ? (...args) => (vt_allows(vt) ? hook(...args) : fallback) : hook

export const attach_vt = (display, vt, backend = null) => {
  const { present, drain, close, poll_timeout: timeout } = display
  display.vt = vt
  if (backend !== null && backend !== undefined) {
    backend.vt = vt
    backend.presentScanout = wrap_hook(backend.presentScanout, null, vt)
    backend.presentDirect = wrap_hook(backend.presentDirect, false, vt)
  }
  display.present = async (target) => ((await vt.tick()) === true ? present(target) : null)
  display.drain = async (target, options) => ((await vt.tick()) === true ? drain(target, options) : null)
  display.close = async () => (await vt.stop(), close())
  const wait = typeof vt.wait_ms === 'function' ? vt.wait_ms() : 0
  if (wait > 0) display.poll_timeout = (target, now) => Math.min(timeout?.(target, now) ?? wait, wait)
  return display
}

export const display_poll_fds = (state, inputFds = []) => {
  const fds = []
  const seen = new Set()
  const add = (fd, kind) => {
    if (!Number.isInteger(fd) || fd < 0 || seen.has(fd)) return
    seen.add(fd)
    fds.push({ fd, kind })
  }
  const backend = state.backend
  const cards = [...(backend?.drms?.values?.() ?? [])].sort((left, right) => left.index - right.index)
  for (const card of cards) add(card.drm?.fd, 'drm')
  if (cards.length === 0) add(backend?.drmFd, 'drm')
  for (const entry of inputFds) add(entry.fd, entry.kind ?? 'input')
  return fds
}

export const drain_display = async (state, input, options = {}) => {
  if (!vt_allows(vt_at(state))) return null
  await drain_drm(state, options.drain)
  if (state.backend?.multihead === true) {
    await flush_head_renders(state, options.flip)
  } else {
    await flush_direct_queue(state)
    await flush_prime_await(state)
  }
  tick_sync(state)
  await input.drain(state)
  await state.backend?.syncCursor?.(state)
  await state.hooks?.ext?.randr?.rescan?.(state)
  return null
}

const output_record_for = (records, card, connector) =>
  records.find((record) => record.cardIndex === card.index && record.connectorId === connector.id) ?? {
    name: connector.name,
    id: namespaced_id(connector.id, card.index),
    crtc: 0,
    drmCrtcId: 0,
    cardIndex: card.index,
    cardPath: card.path,
    connectorId: connector.id,
    width: connector.width,
    height: connector.height,
    x: 0,
    y: 0,
    mmWidth: connector.mmWidth,
    mmHeight: connector.mmHeight,
    connected: connector.connected,
    primary: false,
    active: false,
    mode: null,
    modes: connector.modes ?? [],
  }

const candidates_of = (choice, config) => {
  const card = choice.card
  const resources = card.drm.resources ?? { crtcs: [] }
  const primaryCrtc = choice.crtcId !== 0 && choice.crtcId !== undefined
    ? choice.crtcId
    : resources.crtcs?.[0]
  if (primaryCrtc === undefined) throw new Error(`dominux: ${card.path} has no CRTC`)
  const primaryMode = pick_mode(choice.connector, config.mode)
  if (!has_mode(primaryMode)) throw new Error(`dominux: connector ${choice.connector.name} reports no modes`)
  const used = new Set([primaryCrtc])
  const candidates = [{ connector: choice.connector, mode: primaryMode, crtcId: primaryCrtc, primary: true }]
  for (const connector of card.drm.connectors ?? []) {
    if (connector === choice.connector || connector.connected !== true) continue
    const mode = pick_mode(connector)
    if (!has_mode(mode)) continue
    const assign = { ...connector, crtcId: connector.crtcId > 0 && !used.has(connector.crtcId) ? connector.crtcId : 0 }
    const crtcId = pick_crtc(assign, resources, used)
    if (!(crtcId > 0)) continue
    candidates.push({ connector, mode, crtcId, primary: false })
  }
  return candidates
}

const layout_heads = (heads, primary) => {
  const laid = auto_layout(heads.map((head) => ({
    id: head.outputId,
    outputId: head.outputId,
    name: head.name,
    cardIndex: head.cardIndex,
    connectorId: head.connectorId,
    connected: true,
    active: true,
    mode: head.mode,
    width: head.width,
    height: head.height,
    primary: head.primary === true,
  })), primary.outputId, () => null)
  for (const record of laid.outputs) {
    const head = heads.find((entry) => entry.outputId === record.id)
    if (head === undefined) continue
    head.x = record.x
    head.y = record.y
  }
  return laid
}

export const open_display = async (config = {}, state) => {
  if (config.nested === true) {
    const display = await open_nested(config, state)
    apply_screen(state, display.width, display.height, display.mmWidth, display.mmHeight)
    return display
  }
  if (config.allowHeadless === true) return headless_display(config, state)
  const scope = scope_of(config)
  const opened_cards = await open_cards_for(config)
  const cards = scope_cards(opened_cards, scope)
  if (cards.length === 0) throw new Error('dominux: no /dev/dri/cardN could be opened')
  const choice = choose_driven(cards, config)
  if (choice === null) throw new Error(`dominux: no card has a connected output (found ${cards.length})`)
  const candidates = candidates_of(choice, config)
  const leaseCard = opened_cards.find((card) => card.leased === true) ?? null
  const leased = leaseCard !== null
  const leaseFd = leaseCard?.leaseFd ?? null
  const leaseId = leaseCard?.leaseId ?? null
  const leaseSocket = config.leaseSocket ?? null
  const vulkan = await create_vulkan({
    enableValidation: config.validation === true,
    card: { path: choice.card.path },
  })
  const renderer = await create_renderer(vulkan)
  const forceCpu = config.scanout === 'cpu'
  const directEnabled = config.directScanout !== false && env('DOMINUX_DIRECT_SCANOUT') !== '0'
  const backend = {
    display: null,
    outputs: [],
    vulkan,
    renderer,
    drms: new Map(cards.map((card) => [card.index, card])),
    cpuScanout: forceCpu,
    heads: [],
    multihead: false,
    rootImage: null,
    needFullCompose: true,
    layoutOrigin: { x: 0, y: 0 },
    layoutKey: '',
    directEnabled,
    direct: null,
    directQueue: [],
    directPending: false,
    monoOffset: 0,
    pixmapFbs: new Set(),
    cursorInHardware: false,
    cursorProxied: false,
    cursorAt: null,
    planeModifiers: [],
    flipOps: null,
    hotplugEvents: [],
    hotplugSchedule: new Map(),
    autoDisabled: new Set(),
    primaryCardIndex: choice.card.index,
    configOutput: choice.connector.name,
    configMode: config.mode ?? null,
    destroyModeBlobs: true,
    hardwareCursor: false,
    leaseFd,
    leaseId,
    leased,
    leaseSocket,
  }
  state.backend = backend
  install_aliases(backend)
  const ops = merge_ops()
  const records = merge_outputs(cards, null, scope)
  const opened_vt = await open_vt({
    drm_fd: choice.card.drm.fd,
    vt: config.vt ?? null,
    vtMode: config.vtMode ?? 'handover',
    activate: config.autoActivate !== false,
    lease: leased,
    on_acquired: () => reacquired(state),
  }).catch(the_error)
  const vt = opened_vt instanceof Error ? null : opened_vt
  const heads = []
  for (const candidate of candidates) {
    const record = output_record_for(records, choice.card, candidate.connector)
    const head = await attach_head(state, { ...record, x: 0, y: 0 }, choice.card, candidate.mode,
      candidate.crtcId, { primary: candidate.primary, dedicated: false, cpu: forceCpu, withCursor: true, ops })
      .catch(the_error)
    if (head instanceof Error || head === null || head === undefined) {
      const message = head instanceof Error ? head.message : 'setup failed'
      console.error(`dominux: skipping ${candidate.connector.name}: ${message}`)
      continue
    }
    heads.push(head)
  }
  if (heads.length === 0) {
    if (vt !== null) await vt.stop().catch(the_error)
    await renderer.destroy().catch(the_error)
    await vulkan.destroy().catch(the_error)
    throw new Error('dominux: no output could be enabled')
  }
  backend.heads = heads
  const primary = heads.find((head) => head.primary === true) ?? heads[0]
  for (const head of heads) head.primary = head === primary
  state.randrPrimary = primary.outputId
  layout_heads(heads, primary)
  backend.multihead = heads.length > 1
  if (backend.multihead !== true) {
    const head = heads[0]
    if (head.scanoutImage === null || head.scanoutImage === undefined) {
      const image = renderer.image(head.width, head.height)
      if (!(image instanceof Error) && image !== null && image !== undefined) {
        head.scanoutImage = image
        head.ownsScanoutImage = true
      }
    } else {
      head.ownsScanoutImage = true
    }
  }
  backend.outputs = merge_outputs(cards, heads.map((head) => ({
    cardIndex: head.cardIndex,
    connectorId: head.connectorId,
    id: head.outputId,
    mode: head.mode,
    crtcId: head.drmCrtcId,
    x: head.x,
    y: head.y,
    primary: head.primary === true,
    active: true,
  })), scope)
  relayout_screen(state, { damage: false })
  sync_primary_flags(state, primary.outputId)
  update_output_records(state)
  if (backend.multihead === true) backend.needFullCompose = true
  const found = primary.planeProperties !== undefined
    ? await plane_modifiers(primary.cardFd, primary.planeProperties).catch(the_error)
    : []
  backend.planeModifiers = found instanceof Error ? [] : found
  const logind = await open_logind_input(config, state).catch(the_error)
  const input = await open_input({
    screenWidth: state.screen.width,
    screenHeight: state.screen.height,
    filter: config.input ?? null,
    vtMode: config.vtMode ?? 'handover',
    vt: config.vt ?? null,
    logind: logind instanceof Error || logind === null ? null : logind,
    state,
  })
  console.log(`dominux: RandR driving ${primary.name} on ${primary.cardPath} (${choice.reason}); ` +
    `${cards.length} card(s), ${backend.outputs.length} output(s), ${heads.length} active head(s)`)
  for (const head of heads) {
    console.log(`dominux: head ${head.name} ${head.width}x${head.height}+${head.x}+${head.y} ` +
      `crtc=${head.drmCrtcId}${head.primary ? ' primary' : ''}`)
  }
  const display = {
    width: state.screen.width,
    height: state.screen.height,
    mmWidth: state.screen.mmWidth,
    mmHeight: state.screen.mmHeight,
    outputs: backend.outputs,
    get poll_fds() {
      return display_poll_fds(state, input.fds)
    },
    drain: (target, options) => drain_display(target, input, options),
    present: (target) => present_kms(target),
    poll_timeout: (target, now) => kms_timeout(target, now),
    close: async () => {
      await input.close()
      if (!(logind instanceof Error) && logind !== null && typeof logind.close === 'function') await logind.close().catch(the_error)
      for (const head of backend.heads) await release_scanout(backend, head, ops).catch(the_error)
      await renderer.destroy().catch(the_error)
      await vulkan.destroy().catch(the_error)
      const shim = await load_shim()
      const fds = new Set()
      for (const card of backend.drms?.values?.() ?? []) {
        if (Number.isInteger(card.drm?.fd) && card.drm.fd >= 0) fds.add(card.drm.fd)
      }
      for (const fd of fds) await shim.close(fd).catch(the_error)
    },
  }
  backend.display = display
  const single = heads[0]
  backend.presentScanout = backend.multihead === true
    ? () => null
    : single.cpuScanout === true ? present_cpu : present_prime
  backend.presentDirect = (target, window, pixmap, record) => present_direct(target, window, pixmap, record)
  const hardwareCursor = single.cursorPlaneId > 0 && env('DOMINUX_HW_CURSOR') !== '0'
  backend.hardwareCursor = hardwareCursor
  const cursorPlane = backend.multihead !== true && hardwareCursor
    ? { id: single.cursorPlaneId }
    : null
  install_hardware_cursor(state, cursorPlane, single.cursorCaps ?? {})
  wrap_cursor_visibility(state)
  set_cursor(state, 'default')
  if (vt !== null) attach_vt(display, vt, backend)
  return display
}
