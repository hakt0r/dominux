// display — the integration contract main.js drives: KMS + Vulkan + evdev, or a
// headless screen with no fds. Startup failures reject with the original Error.

import { env } from 'rt:io'
import {
  open_drm,
  pick_mode,
  find_primary_plane,
  find_cursor_plane,
  cursor_max_size,
  create_mode_blob,
  add_fb2,
  create_scanout_buffers,
  write_dumb_full,
  prime_fd_to_handle,
  set_crtc,
  page_flip,
  atomic_flip,
  wait_page_flip,
  plane_modifiers,
  DRM_FORMAT_XRGB8888,
  DRM_FORMAT_MOD_LINEAR,
} from './drm.js'
import { create_vulkan, create_scanout_image } from './vulkan.js'
import { create_renderer } from './vk/renderer.js'
import { open_input } from './evdev.js'
import { load_shim } from './shim.js'
import { open_nested } from './nested.js'
import { set_cursor, install_hardware_cursor } from './cursor.js'
import { compose, compose_and_present } from './compositor.js'
import { carry_damage, take_screen_damage } from '../server/damage.js'
import {
  direct_still_valid,
  flush_direct_queue,
  leave_direct,
  present_direct,
  reap_pixmap_fbs,
  sync_direct_content,
} from './direct.js'
import { record_vblank, refresh_of_mode } from './vblank.js'

const EINVAL = 22
// No deadline means "sleep until an fd is ready": an idle desktop must not
// wake, and JS timers can only run between poll iterations, so the loop caps
// an infinite request at its own safety interval.
const NO_DEADLINE = Infinity
const FALLBACK_REFRESH = 60
const the_error = (error) => error

// A SYNC alarm or Await on a system counter names the wall-clock millisecond it
// is due; the poll must wake then even when no page flip and no damage will
// ever arrive, and must sleep forever when nothing is armed.
const sync_wait = (target, now) => {
  const deadline = target.syncDeadline
  if (deadline === undefined) return NO_DEADLINE
  return Math.max(0, Math.floor(deadline - now))
}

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
  if (state?.input?.pointer !== undefined) {
    state.input.pointer.x = Math.min(state.input.pointer.x, width - 1)
    state.input.pointer.y = Math.min(state.input.pointer.y, height - 1)
  }
}
const deliver_xi = (state) => {
  const events = state.inputEvents ?? []
  state.inputEvents = []
  if (typeof state.xiDeliver !== 'function') return
  for (const event of events) state.xiDeliver(event)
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
    poll_timeout: sync_wait,
    drain: tick_sync,
    present: async () => null,
    flush_input: (target) => deliver_xi(target),
    close: async () => {},
  }
  state.backend = { ...(state.backend ?? {}), display, headless: true }
  set_cursor(state, 'default')
  return display
}
const output_record = (connector, chosen, mode) => ({
  name: connector.name,
  id: connector.id,
  crtc: connector.crtcId,
  width: connector.width,
  height: connector.height,
  x: 0,
  y: 0,
  mmWidth: connector.mmWidth,
  mmHeight: connector.mmHeight,
  connected: connector.connected,
  primary: connector === chosen,
  mode: connector === chosen ? mode : connector.mode,
})

const choose_output = (connectors, name) => {
  const connected = connectors.filter((connector) => connector.connected)
  if (name !== undefined) {
    const match = connected.find((connector) => connector.name === name)
    if (match !== undefined) return match
  }
  return connected[0] ?? null
}

const commit_plane = (target, fbId) => {
  const kms = target.backend.kms
  return set_crtc(target.backend.drmFd, {
    crtcId: kms.crtcId,
    fbId,
    connectors: [kms.connectorId],
    mode: kms.mode,
  })
}

const pointer_of = (state) => {
  const pointer = state.input?.pointer
  return pointer === undefined ? null : { x: Math.round(pointer.x), y: Math.round(pointer.y) }
}

const drawable_damage = (state) => (state.pendingDamage?.length ?? 0) > 0

const cursor_damaged = (state) => {
  const pointer = pointer_of(state)
  if (pointer === null || state.cursorVisible === false) return false
  if (state.cursor === undefined || state.cursor === null) return false
  const previous = state.backend.cursorAt ?? null
  return previous === null || previous.x !== pointer.x || previous.y !== pointer.y
}

const frame_period = (backend) => 1000 / refresh_of_mode(backend.kms?.mode)

const remaining = (deadline, now) => Math.max(0, (deadline ?? 0) - now)

const copy_rects = async (target, buffer, rects) => {
  const backend = target.backend
  const shadow = backend.scanoutShadow
  const pitch = buffer.dumb.pitch
  for (const rect of rects) {
    const pixels = await Promise.resolve(backend.renderer.readback(backend.scanoutImage, rect)).catch(the_error)
    if (pixels instanceof Error) return pixels
    const row = rect.width * 4
    for (let index = 0; index < rect.height; index++) {
      shadow.set(pixels.subarray(index * row, (index + 1) * row), (rect.y + index) * pitch + rect.x * 4)
    }
  }
  return write_dumb_full(buffer.dumb, shadow)
}

const first_frame = async (target) => {
  const backend = target.backend
  const kms = backend.kms
  const rect = { x: 0, y: 0, width: kms.width, height: kms.height }
  for (const buffer of backend.buffers) {
    const copied = await copy_rects(target, buffer, [rect])
    if (copied instanceof Error) return copied
  }
  const committed = await commit_plane(target, backend.buffers[0].fbId).catch(the_error)
  if (committed instanceof Error) return committed
  backend.frontIndex = 0
  backend.kms.fbId = backend.buffers[0].fbId
  backend.scanoutFb = backend.buffers[0].fbId
  backend.modeSet = true
  backend.cursorAt = pointer_of(target)
  return null
}

const flip_to = async (target, index) => {
  const backend = target.backend
  const kms = backend.kms
  const front = backend.buffers[index].fbId
  const result = await page_flip(backend.drmFd, kms.crtcId, front)
  if (result.ok === true) {
    backend.flipPending = true
    backend.flipIndex = index
    backend.scanoutFb = front
    backend.nextFrameAt = Date.now() + frame_period(backend)
    backend.flipIssuedAt = Date.now()
    return null
  }
  if (result.errno === EINVAL) {
    const atomic = await atomic_flip(backend.drmFd, {
      crtcId: kms.crtcId,
      planeId: kms.planeId,
      fbId: front,
      width: kms.width,
      height: kms.height,
    }).catch(the_error)
    if (!(atomic instanceof Error) && atomic.ok === true) {
      backend.flipPending = true
      backend.flipIndex = index
      backend.scanoutFb = front
      backend.nextFrameAt = Date.now() + frame_period(backend)
      backend.flipIssuedAt = Date.now()
      return null
    }
    const committed = await commit_plane(target, front).catch(the_error)
    if (committed instanceof Error) return committed
    backend.frontIndex = index
    backend.scanoutFb = front
    backend.flipFallbacks = (backend.flipFallbacks ?? 0) + 1
    return null
  }
  return new Error(`dominux: PAGE_FLIP crtc=${kms.crtcId}: ${result.message}`)
}

// XFixes hide/show must also silence a software cursor: a client that hides the
// pointer expects frames without one.
const wrap_cursor_visibility = (state) => {
  const backend = state.backend
  const hide = backend.hide_cursor
  const show = backend.show_cursor
  backend.hide_cursor = () => {
    state.cursorVisible = false
    return typeof hide === 'function' ? hide() : null
  }
  backend.show_cursor = () => {
    state.cursorVisible = true
    return typeof show === 'function' ? show() : null
  }
}

const bind_root_scanout = (state, image) => {
  const root = state.resources.get(state.screen.root)
  if (root === null || root === undefined) return
  image.opaque = root.depth !== 32
  root.image = image
  root.imageWidth = state.screen.width
  root.imageHeight = state.screen.height
}

const present_cpu = async (target, rects) => {
  const backend = target.backend
  if (backend.flipPending === true) return null
  if (backend.modeSet !== true) return first_frame(target)
  if (rects.length === 0) return null
  const index = 1 - backend.frontIndex
  const copied = await copy_rects(target, backend.buffers[index], rects)
  if (copied instanceof Error) return copied
  return flip_to(target, index)
}

// The export buffer is scanned out continuously, so a completed transfer is
// already visible: the KMS modeset only has to happen once, at mode set. A
// SETCRTC per damaged frame costs ~9ms and delays every keystroke by a frame.
const return_to_composed = async (target) => {
  const backend = target.backend
  const kms = backend.kms
  const front = kms.fbId
  const result = await page_flip(backend.drmFd, kms.crtcId, front)
  if (result.ok === true) {
    backend.flipPending = true
    backend.scanoutFb = front
    backend.nextFrameAt = Date.now() + frame_period(backend)
    backend.flipIssuedAt = Date.now()
    return null
  }
  if (result.errno === EINVAL) {
    const atomic = await atomic_flip(backend.drmFd, {
      crtcId: kms.crtcId,
      planeId: kms.planeId,
      fbId: front,
      width: kms.width,
      height: kms.height,
    }).catch(the_error)
    if (!(atomic instanceof Error) && atomic.ok === true) {
      backend.flipPending = true
      backend.scanoutFb = front
      backend.nextFrameAt = Date.now() + frame_period(backend)
      backend.flipIssuedAt = Date.now()
      return null
    }
    const committed = await commit_plane(target, front).catch(the_error)
    if (committed instanceof Error) return committed
    backend.scanoutFb = front
    return null
  }
  return new Error(`dominux: PAGE_FLIP crtc=${kms.crtcId}: ${result.message}`)
}

const present_prime = async (target) => {
  const backend = target.backend
  if (backend.modeSet === true) {
    if (backend.primeReturn !== true) return null
    backend.primeReturn = false
    return return_to_composed(target)
  }
  const committed = await commit_plane(target, backend.kms.fbId).catch(the_error)
  if (committed instanceof Error) return committed
  backend.modeSet = true
  backend.scanoutFb = backend.kms.fbId
  backend.cursorAt = pointer_of(target)
  return null
}

// DRM event timestamps are CLOCK_MONOTONIC while the server schedules in
// Date.now() microseconds; one captured offset keeps both in one time base.
const flip_ust = (backend, flip) => {
  const mono = flip.tvSec * 1000000 + flip.tvUsec
  if (!(mono > 0)) return Date.now() * 1000
  if (!(backend.monoOffset > 0)) backend.monoOffset = Date.now() * 1000 - mono
  return mono + backend.monoOffset
}

const complete_flip = (target, flip) => {
  const backend = target.backend
  target.frame = flip.frame
  record_vblank(target, flip.frame, flip_ust(backend, flip))
  tick_sync(target, flip.frame)
  if (backend.flipIndex !== null && backend.flipIndex !== undefined) {
    backend.frontIndex = backend.flipIndex
    backend.flipIndex = null
  }
  backend.flipPending = false
  backend.directPending = false
  backend.nextFrameAt = Date.now()
  backend.flipCount = (backend.flipCount ?? 0) + 1
  reap_pixmap_fbs(backend)
}

const unmapped = async (shim, backend) => {
  for (const buffer of backend.buffers ?? []) await shim.munmap(buffer.dumb.mapPtr, buffer.dumb.size)
}

export const readback_pending = (target) => (target.pendingReadbacks?.length ?? 0) > 0

// A pending GetImage must see the composited truth, including before the first
// client frame has reached the scanout.
export const compose_for_readback = async (target) => {
  const backend = target.backend
  if (backend.direct !== null && backend.direct !== undefined) await sync_direct_content(target, backend.direct)
  compose(target)
  return null
}

// Damage is the only reason to compose. An idle tick must stay silent: the
// kernel wakes the loop for input, client traffic and page flips, so a timer
// that recomposes the whole screen once a second is pure waste.
const stale_flip = (backend, now) => {
  if (backend.flipPending !== true && backend.directPending !== true) return false
  return (backend.flipIssuedAt ?? 0) > 0 && now - backend.flipIssuedAt > frame_period(backend) * 4
}

const present_kms = async (target) => {
  const backend = target.backend
  if (backend.renderer === null || backend.renderer === undefined) return null
  if (readback_pending(target) === true) {
    await compose_for_readback(target)
    return null
  }
  if (stale_flip(backend, Date.now()) === true) {
    backend.flipPending = false
    backend.directPending = false
  }
  if (backend.flipPending === true) return null
  if (backend.directPending === true) return null
  const damage = take_screen_damage(target)
  const first = backend.modeSet !== true
  const stale = backend.direct !== null && direct_still_valid(target, backend.direct) !== true
  if (!first && !stale && damage.length === 0) return null
  const leaving = backend.direct !== null && (stale || damage.length > 0)
  const rects = first || leaving ? [{ x: 0, y: 0, width: target.screen.width, height: target.screen.height }] : damage
  if (leaving) await leave_direct(target)
  const now = Date.now()
  const result = await compose_and_present(target, rects)
  if (result instanceof Error) {
    if (backend.composeErrorLogged !== true) {
      backend.composeErrorLogged = true
      console.error(`dominux: composition failed: ${result.message}`)
    }
    carry_damage(target, rects)
  } else backend.nextFrameAt = now + frame_period(backend)
  return result
}

// A Present completion is a scheduled event, not damage. Direct scanout in
// particular leaves the compositor idle between flips, so without this cap the
// loop would sleep for a full second and starve the client's idle fence.
const present_deadline = (target, now) => {
  let earliest = Infinity
  for (const entry of target.presents ?? []) earliest = Math.min(earliest, entry.ust)
  if (earliest === Infinity) return NO_DEADLINE
  return Math.max(0, Math.floor((earliest - now * 1000) / 1000))
}

const kms_timeout = (target, now) => {
  const backend = target.backend
  const presents = present_deadline(target, now)
  const sync = sync_wait(target, now)
  const cap = (value) => Math.min(value, presents, sync)
  let value
  if ((backend.residualDamage?.length ?? 0) > 0) value = cap(0)
  else if (backend.directPending === true || backend.flipPending === true) value = cap(remaining(backend.nextFrameAt, now))
  else if (backend.modeSet !== true) value = cap(drawable_damage(target) ? 0 : NO_DEADLINE)
  else if (!drawable_damage(target) && !cursor_damaged(target)) value = cap(NO_DEADLINE)
  else value = cap(remaining(backend.nextFrameAt, now))
  return value
}

export const open_display = async (config = {}, state) => {
  if (config.nested === true) {
    const display = await open_nested(config, state)
    apply_screen(state, display.width, display.height, display.mmWidth, display.mmHeight)
    return display
  }
  if (config.allowHeadless === true) return headless_display(config, state)
  if (config.card === undefined) {
    throw new Error('dominux: config.card is unset and config.allowHeadless is not true')
  }
  const drm = await open_drm(config.card)
  const chosen = choose_output(drm.connectors, config.output)
  if (chosen === null) throw new Error(`dominux: ${config.card} has no connected output`)
  const mode = pick_mode(chosen)
  if (mode === null) throw new Error(`dominux: connector ${chosen.name} reports no modes`)
  const crtcId = chosen.crtcId !== 0 ? chosen.crtcId : drm.resources.crtcs[0]
  if (crtcId === undefined) throw new Error(`dominux: ${config.card} has no CRTC`)
  chosen.crtcId = crtcId
  const plane = await find_primary_plane(drm.fd, drm.resources, crtcId)
  if (plane === null) throw new Error(`dominux: CRTC ${crtcId} has no primary plane`)
  const cursorPlane = await find_cursor_plane(drm.fd, drm.resources, crtcId)
  const cursorCaps = await cursor_max_size(drm.fd)
  const vulkan = await create_vulkan({ enableValidation: config.validation === true })
  const renderer = await create_renderer(vulkan)
  const forceCpu = config.scanout === 'cpu'
  let scanoutImage = null
  let exportImage = null
  if (!forceCpu) {
    const exported = await create_scanout_image(vulkan, mode.hdisplay, mode.vdisplay, DRM_FORMAT_XRGB8888).catch(the_error)
    if (!(exported instanceof Error)) {
      exportImage = exported
      scanoutImage = renderer.image(mode.hdisplay, mode.vdisplay)
    } else {
      console.error(`dominux: dmabuf scanout unavailable: ${exported.message}`)
    }
  }
  const canPrime = exportImage !== null
  if (scanoutImage === null) scanoutImage = renderer.image(mode.hdisplay, mode.vdisplay)
  let fbId = 0
  if (canPrime) {
    const gemHandle = await prime_fd_to_handle(drm.fd, exportImage.fd)
    fbId = await add_fb2(
      drm.fd,
      { handle: gemHandle, pitch: exportImage.stride },
      mode.hdisplay,
      mode.vdisplay,
      DRM_FORMAT_XRGB8888,
      DRM_FORMAT_MOD_LINEAR,
    )
  }
  const found = await plane_modifiers(drm.fd, plane.properties).catch(the_error)
  const planeModifiers = found instanceof Error ? [] : found
  const cpuScanout = forceCpu || !canPrime
  const buffers = cpuScanout ? await create_scanout_buffers(drm.fd, mode.hdisplay, mode.vdisplay) : null
  const scanoutShadow = buffers === null ? null : new Uint8Array(buffers[0].dumb.pitch * mode.vdisplay)
  if (buffers !== null) fbId = buffers[0].fbId
  const modeId = await create_mode_blob(drm.fd, mode)
  const mmWidth = chosen.mmWidth > 0 ? chosen.mmWidth : Math.round((mode.hdisplay * 25.4) / 96)
  const mmHeight = chosen.mmHeight > 0 ? chosen.mmHeight : Math.round((mode.vdisplay * 25.4) / 96)
  apply_screen(state, mode.hdisplay, mode.vdisplay, mmWidth, mmHeight)
  const input = await open_input({
    screenWidth: mode.hdisplay,
    screenHeight: mode.vdisplay,
    filter: config.input ?? null,
  })
  const shim = await load_shim()
  const outputs = drm.connectors.map((connector) => output_record(connector, chosen, mode))
  const display = {
    width: mode.hdisplay,
    height: mode.vdisplay,
    mmWidth,
    mmHeight,
    outputs,
    poll_fds: [
      { fd: drm.fd, kind: 'drm' },
      ...input.fds.map((entry) => ({ fd: entry.fd, kind: 'input' })),
    ],
    drain: async (target) => {
      let flips = 0
      while (flips < 8) {
        const flip = await wait_page_flip(target.backend.drmFd)
        if (flip === null) break
        complete_flip(target, flip)
        flips += 1
      }
      await flush_direct_queue(target)
      tick_sync(target)
      target.inputEvents = await input.drain(target)
      await target.backend.syncCursor?.()
    },
    present: (target) => present_kms(target),
    poll_timeout: (target, now) => kms_timeout(target, now),
    flush_input: (target) => deliver_xi(target),
    close: async () => {
      await input.close()
      if (exportImage !== null && Number.isInteger(exportImage.fd) && exportImage.fd >= 0) await shim.close(exportImage.fd)
      await unmapped(shim, state.backend)
      await renderer.destroy()
      await vulkan.destroy()
      await shim.close(drm.fd)
    },
  }
  const kms = {
    crtcId,
    planeId: plane.id,
    cursorPlaneId: cursorPlane?.id ?? 0,
    modeId,
    connectorId: chosen.id,
    mode,
    width: mode.hdisplay,
    height: mode.vdisplay,
    fbId,
  }
  const directEnabled = config.directScanout !== false && env('DOMINUX_DIRECT_SCANOUT') !== '0'
  state.backend = {
    ...(state.backend ?? {}),
    display,
    outputs,
    vulkan,
    renderer,
    scanoutImage,
    exportImage,
    headless: false,
    drmFd: drm.fd,
    kms,
    cpuScanout,
    buffers,
    scanoutShadow,
    frontIndex: 0,
    flipPending: false,
    flipIndex: null,
    flipCount: 0,
    flipFallbacks: 0,
    modeSet: false,
    nextFrameAt: 0,
    flipIssuedAt: 0,
    cursorAt: null,
    cursorInHardware: false,
    planeModifiers,
    scanoutModifier: planeModifiers[0] ?? DRM_FORMAT_MOD_LINEAR,
    scanoutModifierApplied: false,
    scanoutFb: fbId,
    directEnabled,
    direct: null,
    directQueued: null,
    directPending: false,
    primeReturn: false,
    monoOffset: 0,
    pixmapFbs: new Set(),
    presentDirect: (target, window, pixmap) => present_direct(target, window, pixmap),
  }
  state.backend.presentScanout = cpuScanout ? present_cpu : present_prime
  bind_root_scanout(state, scanoutImage)
  if (canPrime) {
    console.log(`dominux: scanout uses the prime fd path with a linear transfer; requested modifier ${DRM_FORMAT_MOD_LINEAR}`)
  }
  install_hardware_cursor(state, env('DOMINUX_HW_CURSOR') === '0' ? null : cursorPlane, cursorCaps)
  wrap_cursor_visibility(state)
  set_cursor(state, 'default')
  return display
}
