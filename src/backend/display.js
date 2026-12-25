// display — the integration contract main.js drives: KMS + Vulkan + evdev, or a
// headless screen with no fds. Startup failures reject with the original Error.

import { env } from 'rt:io'
import {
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
  read_page_flip_events,
  plane_modifiers,
  DRM_FORMAT_XRGB8888,
  DRM_FORMAT_MOD_LINEAR,
} from './drm.js'
import { create_vulkan, create_scanout_image } from './vulkan.js'
import { create_renderer } from './vk/renderer.js'
import { flush_renderer, settle, settle_ready } from './vk/submit.js'
import { open_input } from './evdev.js'
import { load_shim } from './shim.js'
import { open_nested } from './nested.js'
import { set_cursor, install_hardware_cursor } from './cursor.js'
import { compose, compose_and_present, free_export } from './compositor.js'
import { create_scanout_targets, dispose_scanout_targets } from './scanout-targets.js'
import { carry_damage, take_screen_damage } from '../server/damage-frame.js'
import {
  direct_still_valid,
  flush_direct_queue,
  leave_direct,
  present_direct,
  reap_pixmap_fbs,
  sync_direct_content,
} from './direct.js'
import { current_msc, record_vblank, refresh_of_mode, period_of } from './vblank.js'
import { present_lead, present_wakeup } from '../server/present.js'
import { trace } from '../server/trace.js'
import { open_vt } from './vt.js'
import { choose_driven, list_card_paths, merge_outputs, open_cards } from './outputs.js'

const EINVAL = 22
// No deadline means "sleep until an fd is ready": an idle desktop must not
// wake, and JS timers can only run between poll iterations, so the loop caps
// an infinite request at its own safety interval.
const NO_DEADLINE = Infinity
const FLIP_WAIT_FRAMES = 4
const PRIME_POLL_MS = 1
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
  if (state?.input?.pointer !== undefined) {
    state.input.pointer.x = Math.min(state.input.pointer.x, width - 1)
    state.input.pointer.y = Math.min(state.input.pointer.y, height - 1)
  }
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
  if (backend.outputOff === true) return null
  if (backend.flipPending === true) return null
  if (backend.modeSet !== true) return first_frame(target)
  if (rects.length === 0) return null
  const index = 1 - backend.frontIndex
  const copied = await copy_rects(target, backend.buffers[index], rects)
  if (copied instanceof Error) return copied
  return flip_to(target, index)
}

const EXPORT_BUFFERS = 3

// The prime path scans out a linear export buffer, so the composed frame must
// land in a buffer that is not on screen and not already queued for the screen.
// Three exports keep one free while a flip is in flight, so composition of the
// next frame overlaps the flip instead of waiting for it.
const create_export_images = async (vulkan, mode) => {
  const images = []
  for (let index = 0; index < EXPORT_BUFFERS; index++) {
    const image = await create_scanout_image(vulkan, mode.hdisplay, mode.vdisplay, DRM_FORMAT_XRGB8888).catch(the_error)
    if (image instanceof Error) {
      await close_export_images(images)
      return image
    }
    images.push(image)
  }
  return images
}

const close_export_images = async (images) => {
  if (images === null || images === undefined || images.length === 0) return
  const shim = await load_shim()
  for (const image of images) {
    if (Number.isInteger(image.fd) && image.fd >= 0) await shim.close(image.fd)
  }
}

const export_framebuffers = async (drm, images) => {
  const fbs = []
  for (const image of images) {
    const handle = await prime_fd_to_handle(drm.fd, image.fd)
    fbs.push(await add_fb2(
      drm.fd,
      { handle, pitch: image.stride },
      image.width,
      image.height,
      DRM_FORMAT_XRGB8888,
      DRM_FORMAT_MOD_LINEAR,
    ))
  }
  return fbs
}

const flip_plane = async (target, fbId) => {
  const backend = target.backend
  const kms = backend.kms
  const result = await page_flip(backend.drmFd, kms.crtcId, fbId)
  if (result.ok === true) {
    return true
  }
  if (result.errno !== EINVAL) return new Error(`dominux: PAGE_FLIP crtc=${kms.crtcId}: ${result.message}`)
  const atomic = await atomic_flip(backend.drmFd, {
    crtcId: kms.crtcId,
    planeId: kms.planeId,
    fbId,
    width: kms.width,
    height: kms.height,
  }).catch(the_error)
  if (!(atomic instanceof Error) && atomic.ok === true) {
    return true
  }
  const committed = await commit_plane(target, fbId).catch(the_error)
  if (committed instanceof Error) return committed
  return false
}

// Copying into the exported buffer is not a scanout event: a pipe that has
// already latched its framebuffer, and a panel holding a self-refresh frame,
// keep showing the old pixels until KMS commits. Flipping the composed buffer
// is that commit, and its completion is the real vblank anchor on this path.
//
// `compose_and_present` already submitted the frame; this only joins its fence
// (flushing when a late cursor/copy op appeared). One submit, one fence wait,
// and the flip still cannot overtake the composition.
const wait_rendered = (renderer) =>
  renderer.ops.length > 0 ? flush_renderer(renderer, { wait: true }) : settle(renderer)

// Mirrors the renderer's exclusive queue so the wait lands behind any flush
// already in flight instead of racing its submit.
const serialized = (renderer, task) => {
  const run = renderer.serial.then(task, task)
  renderer.serial = run.then(() => undefined, () => undefined)
  return run
}

export const wait_renderer = (renderer) => serialized(renderer, () => wait_rendered(renderer))

// A driver without vkGetFenceStatus cannot be asked, so it falls back to the
// bounded wait rather than leaving the frame pending forever.
const prime_settle = async (renderer) => {
  const settled = await settle_ready(renderer).catch(the_error)
  if (!(settled instanceof Error)) return settled
  await settle(renderer)
  return true
}

// The composed frame is already submitted; this joins its fence without
// stopping the isolate. Late cursor/copy ops become the second and last batch
// of the frame once the first submission has completed.
const prime_ready_body = async (renderer) => {
  if (renderer.pending === true && (await prime_settle(renderer)) !== true) return false
  if (renderer.ops.length === 0) return true
  const flushed = await flush_renderer(renderer, { wait: false })
  if (flushed instanceof Error) return flushed
  return prime_settle(renderer)
}

const prime_ready = (renderer) => serialized(renderer, () => prime_ready_body(renderer))

const prime_stale = (backend) =>
  Date.now() - (backend.primeAwaitAt ?? 0) > frame_period(backend) * FLIP_WAIT_FRAMES

const defer_prime = (backend, index, first) => {
  backend.primeAwait = { index, first }
  backend.primeAwaitAt = Date.now()
  trace('prime/wait', () => ({ index, first }))
  return null
}

const flip_prime = async (target, index) => {
  const backend = target.backend
  const flipped = await flip_plane(target, backend.exportFbs[index]).catch(the_error)
  if (flipped instanceof Error) return flipped
  backend.scanoutFb = backend.exportFbs[index]
  backend.nextFrameAt = Date.now() + frame_period(backend)
  backend.flipIssuedAt = Date.now()
  if (flipped === true) {
    backend.flipPending = true
    backend.primeFlipTo = index
    trace('flip', () => ({ index }))
    return null
  }
  backend.primeFront = index
  backend.kms.fbId = backend.exportFbs[index]
  return null
}

const commit_prime = async (target, index) => {
  const backend = target.backend
  const ready = await prime_ready(backend.renderer).catch(the_error)
  if (ready instanceof Error) return ready
  return ready === true ? flip_prime(target, index) : defer_prime(backend, index, false)
}

// The GPU finishes between ticks; the flip is issued on the first tick that
// observes the fence. The bounded wait is only for a driver that never signals.
const flush_prime_await = async (target) => {
  const backend = target.backend
  const awaiting = backend.primeAwait
  if (awaiting === null || awaiting === undefined) return null
  let ready = await prime_ready(backend.renderer).catch(the_error)
  if (ready instanceof Error) return ready
  if (ready !== true && prime_stale(backend) === true) {
    const waited = await wait_renderer(backend.renderer).catch(the_error)
    if (waited instanceof Error) return waited
    ready = true
  }
  if (ready !== true) return null
  backend.primeAwait = null
  if (awaiting.first === true) return commit_first(target, awaiting.index)
  return flip_prime(target, awaiting.index)
}

const commit_first = async (target, index) => {
  const backend = target.backend
  const committed = await commit_plane(target, backend.exportFbs[index]).catch(the_error)
  if (committed instanceof Error) return committed
  backend.kms.fbId = backend.exportFbs[index]
  backend.primeFront = index
  backend.modeSet = true
  backend.scanoutFb = backend.kms.fbId
  backend.cursorAt = pointer_of(target)
  const now = Date.now() * 1000
  target.flipDone?.(target, index, current_msc(target, now), now)
  return null
}

const present_prime = async (target) => {
  const backend = target.backend
  if (backend.outputOff === true) return null
  const index = backend.primeBack
  if (backend.primeAwait !== null && backend.primeAwait !== undefined) return null
  if (backend.modeSet !== true) {
    const ready = await prime_ready(backend.renderer).catch(the_error)
    if (ready instanceof Error) return ready
    return ready === true ? commit_first(target, index) : defer_prime(backend, index, true)
  }
  if (backend.flipPending === true) {
    backend.primeStaged = index
    return null
  }
  return commit_prime(target, index)
}

// DRM event timestamps are CLOCK_MONOTONIC while the server schedules in
// Date.now() microseconds; one captured offset keeps both in one time base.
const flip_ust = (backend, flip) => {
  const mono = flip.tvSec * 1000000 + flip.tvUsec
  if (!(mono > 0)) return Date.now() * 1000
  if (!(backend.monoOffset > 0)) backend.monoOffset = Date.now() * 1000 - mono
  return mono + backend.monoOffset
}

// nvidia-drm reports sequence 0 in every flip event. Fall back to a counter
// advanced by the event's own vblank timestamp so the Present clock still
// anchors to the panel instead of to server start.
export const resolve_flip_msc = (target, flip, ust) => {
  const backend = target.backend
  const last = backend.lastFlip ?? null
  const frame = flip.frame ?? 0
  const next = (msc) => {
    backend.lastFlip = { msc, ust }
    return msc
  }
  if (frame > 0) return next(last !== null && frame <= last.msc ? last.msc + 1 : frame)
  if (last === null) return next(Math.max(1, current_msc(target, ust)))
  const steps = Math.max(1, Math.round((ust - last.ust) / Math.max(1, period_of(target))))
  return next(last.msc + steps)
}

const settle_prime_flip = (backend) => {
  if (backend.primeFlipTo === null || backend.primeFlipTo === undefined) return null
  backend.primeFront = backend.primeFlipTo
  backend.kms.fbId = backend.exportFbs[backend.primeFront]
  backend.primeFlipTo = null
  return null
}

const complete_flip = (target, flip) => {
  const backend = target.backend
  const index = backend.exportImages === null || backend.exportImages === undefined ? null : backend.primeFlipTo ?? null
  const ust = flip_ust(backend, flip)
  const msc = resolve_flip_msc(target, flip, ust)
  const direct = backend.direct?.record ?? null
  if (direct !== null) backend.direct.record = null
  target.frame = msc
  record_vblank(target, msc, ust)
  tick_sync(target, msc)
  if (backend.flipIndex !== null && backend.flipIndex !== undefined) {
    backend.frontIndex = backend.flipIndex
    backend.flipIndex = null
  }
  settle_prime_flip(backend)
  backend.flipPending = false
  backend.directPending = false
  backend.nextFrameAt = Date.now()
  backend.flipCount = (backend.flipCount ?? 0) + 1
  reap_pixmap_fbs(backend)
  trace('flipdone', () => ({ index, msc }))
  target.flipDone?.(target, index, msc, ust)
  if (direct !== null && direct !== undefined) target.directFlipDone?.(target, direct, msc, ust)
}

const unmapped = async (shim, backend) => {
  for (const buffer of backend.buffers ?? []) await shim.munmap(buffer.dumb.mapPtr, buffer.dumb.size)
}

// A VT switch away may have cancelled the last flip without delivering its
// event; the switch back re-programs the CRTC and repaints the whole screen
// because another master may have owned the card in between.
const reacquired = async (state) => {
  const backend = state.backend
  settle_prime_flip(backend)
  backend.flipPending = false
  backend.flipIndex = null
  backend.directPending = false
  backend.primeAwait = null
  backend.primeStaged = null
  backend.nextFrameAt = 0
  if (backend.outputOff === true) return null
  const fbId = backend.scanoutFb > 0 ? backend.scanoutFb : backend.kms?.fbId ?? 0
  if (!(fbId > 0)) return null
  const committed = await commit_plane(state, fbId).catch(the_error)
  if (committed instanceof Error) {
    if (backend.vtErrorLogged !== true) {
      backend.vtErrorLogged = true
      console.error(`dominux: VT reacquire could not set the CRTC: ${committed.message}`)
    }
    return null
  }
  return carry_damage(state, [{ x: 0, y: 0, width: state.screen.width, height: state.screen.height }])
}

const attach_vt = (display, vt) => {
  const present = display.present
  const close = display.close
  display.vt = vt
  display.present = async (target) => ((await vt.tick()) === true ? present(target) : null)
  display.close = async () => {
    await vt.stop()
    return close()
  }
  return display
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

const commit_staged = async (target) => {
  const backend = target.backend
  const index = backend.primeStaged
  backend.primeStaged = null
  return commit_prime(target, index)
}

export const present_kms = async (target) => {
  const backend = target.backend
  if (backend.outputOff === true) {
    take_screen_damage(target)
    backend.sceneDirty = false
    return null
  }
  if (backend.renderer === null || backend.renderer === undefined) {
    backend.sceneDirty = false
    return null
  }
  if (readback_pending(target) === true) {
    await compose_for_readback(target)
    backend.sceneDirty = false
    return null
  }
  if (stale_flip(backend, Date.now()) === true) {
    settle_prime_flip(backend)
    backend.flipPending = false
    backend.directPending = false
  }
  if (backend.primeStaged !== null) {
    return backend.flipPending === true ? null : commit_staged(target)
  }
  if (backend.directPending === true) return null
  if (backend.primeAwait !== null && backend.primeAwait !== undefined) return null
  if (backend.exportImages !== null && backend.exportImages !== undefined && free_export(backend) === null) {
    trace('kms/wait', () => ({ reason: 'no free export', front: backend.primeFront, flip: backend.primeFlipTo, staged: backend.primeStaged }))
    return null
  }
  const damage = take_screen_damage(target)
  backend.sceneDirty = false
  const first = backend.modeSet !== true
  const stale = backend.direct !== null && direct_still_valid(target, backend.direct) !== true
  trace('kms/damage', () => ({ count: damage.length, first, stale, flipPending: backend.flipPending, directPending: backend.directPending }))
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
  const lead = present_lead(period_of(target))
  return Math.max(0, Math.floor((earliest - lead - now * 1000) / 1000))
}

export const kms_timeout = (target, now) => {
  const backend = target.backend
  const presents = present_deadline(target, now)
  const sync = sync_wait(target, now)
  const wake = present_wakeup(target, now)
  const cap = (value) => Math.min(value, presents, sync, wake)
  let value
  if ((backend.residualDamage?.length ?? 0) > 0) value = cap(0)
  else if (backend.primeAwait !== null && backend.primeAwait !== undefined) {
    value = cap(PRIME_POLL_MS)
  }
  else if (backend.directPending === true || backend.flipPending === true) {
    // The DRM fd wakes the poll when the flip completes; this timer only exists
    // to run the stale-flip check, and must never be zero or the loop spins.
    value = cap(Math.max(remaining(backend.nextFrameAt, now), frame_period(backend) * FLIP_WAIT_FRAMES))
  }
  else if (backend.sceneDirty === true) value = cap(0)
  else if (backend.outputOff === true) value = cap(NO_DEADLINE)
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
  const paths = await list_card_paths({ preferred: config.card })
  const cards = await open_cards(paths)
  if (cards.length === 0) throw new Error('dominux: no /dev/dri/cardN could be opened')
  const choice = choose_driven(cards, config)
  if (choice === null) throw new Error(`dominux: no card has a connected output (found ${cards.length})`)
  const drm = choice.card.drm
  const chosen = choice.connector
  const mode = pick_mode(chosen, config.mode)
  if (mode === null) throw new Error(`dominux: connector ${chosen.name} reports no modes`)
  const crtcId = choice.crtcId !== 0 ? choice.crtcId : drm.resources.crtcs[0]
  if (crtcId === undefined) throw new Error(`dominux: ${choice.card.path} has no CRTC`)
  chosen.crtcId = crtcId
  const plane = await find_primary_plane(drm.fd, drm.resources, crtcId)
  if (plane === null) throw new Error(`dominux: CRTC ${crtcId} has no primary plane`)
  const cursorPlane = await find_cursor_plane(drm.fd, drm.resources, crtcId)
  const cursorCaps = await cursor_max_size(drm.fd)
  const vulkan = await create_vulkan({ enableValidation: config.validation === true })
  const renderer = await create_renderer(vulkan)
  const forceCpu = config.scanout === 'cpu'
  let scanoutImage = null
  let exportImages = null
  let exportFbs = null
  if (!forceCpu) {
    const targets = await create_scanout_targets(drm, vulkan, mode.hdisplay, mode.vdisplay, EXPORT_BUFFERS).catch(the_error)
    if (!(targets instanceof Error) && targets !== null) {
      exportImages = targets.images
      exportFbs = targets.fbs
    } else {
      const images = await create_export_images(vulkan, mode)
      if (images instanceof Error) console.error(`dominux: dmabuf scanout unavailable: ${images.message}`)
      else {
        exportImages = images
        exportFbs = await export_framebuffers(drm, images)
      }
    }
    if (exportImages !== null) scanoutImage = renderer.image(mode.hdisplay, mode.vdisplay)
  }
  const canPrime = exportImages !== null
  if (scanoutImage === null) scanoutImage = renderer.image(mode.hdisplay, mode.vdisplay)
  let fbId = 0
  if (canPrime) fbId = exportFbs[0]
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
    state,
  })
  const shim = await load_shim()
  const outputs = merge_outputs(cards, {
    cardIndex: choice.card.index,
    connectorId: chosen.id,
    mode,
    crtcId,
  })
  console.log(`dominux: RandR driving ${chosen.name} on ${choice.card.path} (${choice.reason}); ` +
    `${cards.length} card(s), ${outputs.length} output(s)`)
  console.log('dominux: only one output is scanned out at a time; xrandr switches which one')
  const display = {
    width: mode.hdisplay,
    height: mode.vdisplay,
    mmWidth,
    mmHeight,
    outputs,
    get poll_fds() {
      return [
        { fd: drm.fd, kind: 'drm' },
        ...input.fds.map((entry) => ({ fd: entry.fd, kind: 'input' })),
      ]
    },
    drain: async (target) => {
      const flips = await read_page_flip_events(target.backend.drmFd)
      for (const flip of flips) complete_flip(target, flip)
      await flush_direct_queue(target)
      await flush_prime_await(target)
      tick_sync(target)
      await input.drain(target)
      await target.backend.syncCursor?.()
      await target.hooks?.ext?.randr?.rescan?.(target)
    },
    present: (target) => present_kms(target),
    poll_timeout: (target, now) => kms_timeout(target, now),
    close: async () => {
      await input.close()
      await dispose_scanout_targets(drm.fd, exportImages, exportFbs, renderer)
      await unmapped(shim, state.backend)
      await renderer.destroy()
      await vulkan.destroy()
      const fds = new Set([drm.fd])
      for (const card of state.backend?.drms?.values?.() ?? []) fds.add(card.drm.fd)
      for (const fd of fds) if (fd >= 0) await shim.close(fd)
    },
  }
  const kms = {
    cardIndex: choice.card.index,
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
    exportImages,
    exportFbs,
    headless: false,
    drmFd: drm.fd,
    drms: new Map(cards.map((card) => [card.index, card])),
    cardPath: choice.card.path,
    kms,
    cpuScanout,
    buffers,
    scanoutShadow,
    frontIndex: 0,
    primeFront: 0,
    primeBack: 0,
    primeFlipTo: null,
    primeStaged: null,
    primeMissed: (exportImages ?? []).map(() => []),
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
    directQueue: [],
    directPending: false,
    primeAwait: null,
    primeAwaitAt: 0,
    monoOffset: 0,
    lastFlip: null,
    pixmapFbs: new Set(),
    presentDirect: (target, window, pixmap, record) => present_direct(target, window, pixmap, record),
    disposeScanout: () => dispose_scanout_targets(drm.fd, exportImages, exportFbs, renderer),
  }
  state.backend.presentScanout = cpuScanout ? present_cpu : present_prime
  bind_root_scanout(state, scanoutImage)
  if (canPrime) {
    console.log(`dominux: scanout uses the prime fd path with a linear transfer; requested modifier ${DRM_FORMAT_MOD_LINEAR}`)
  }
  install_hardware_cursor(state, env('DOMINUX_HW_CURSOR') === '0' ? null : cursorPlane, cursorCaps)
  wrap_cursor_visibility(state)
  set_cursor(state, 'default')
  const vt = await open_vt({ drm_fd: drm.fd, on_acquired: () => reacquired(state) }).catch(the_error)
  if (vt !== null && !(vt instanceof Error)) attach_vt(display, vt)
  return display
}
