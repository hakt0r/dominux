import { present_wakeup } from '../server/present.js'
import { set_cursor } from './cursor.js'
import { clamp_pointer } from './head-layout.js'
import { drain_drm } from './drm-drain.js'
import { flush_direct_queue } from './direct.js'
import { flush_head_renders } from './head-present.js'
import { flush_prime_await } from './kms-present.js'
import { present_kms as kms_present } from './kms-present.js'
const NO_DEADLINE = Infinity, FALLBACK_REFRESH = 60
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
export const apply_screen = (state, width, height, mmWidth, mmHeight) => {
  if (state?.screen !== undefined) {
    state.screen.width = width
    state.screen.height = height
    state.screen.mmWidth = mmWidth
    state.screen.mmHeight = mmHeight
  }
  const root = state?.resources?.get(state?.screen?.root)
  if (root != null) {
    root.width = width
    root.height = height
  }
  clamp_pointer(state)
}
export const headless_display = (config, state) => {
  const width = config.width ?? 1280
  const height = config.height ?? 800, mmWidth = config.mmWidth ?? Math.round((width * 25.4) / 96)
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
      name: 'headless-0',
      id: 0,
      crtc: 0,
      width,
      height,
      x: 0,
      y: 0,
      mmWidth,
      mmHeight,
      connected: true,
      primary: true,
      mode,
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
  if (backend != null) {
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
  if (state.backend?.multihead === true) await flush_head_renders(state, options.flip)
  else {
    await flush_direct_queue(state)
    await flush_prime_await(state)
  }
  tick_sync(state)
  await input.drain(state)
  await state.backend?.syncCursor?.(state)
  await state.hooks?.ext?.randr?.rescan?.(state)
  return null
}
