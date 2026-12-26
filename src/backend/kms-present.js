// kms-present — single-head KMS presentation and the multi-head dispatch.
// The single-head path keeps composing straight into the export buffer; the
// multi-head path delegates to head-present and the virtual root.

import {
  set_crtc,
  write_dumb_full,
  page_flip,
  atomic_flip,
  DRM_FORMAT_XRGB8888,
} from './drm.js'
import { create_scanout_image } from './vulkan.js'
import { load_shim } from './shim.js'
import { compose, compose_and_present, free_export } from './compositor.js'
import { take_screen_damage, carry_damage } from '../server/damage-frame.js'
import { current_msc } from './vblank.js'
import { trace } from '../server/trace.js'
import { direct_still_valid, leave_direct, sync_direct_content } from './direct.js'
import { primary_head } from './head-model.js'
import { mode_width, mode_height } from './head-scanout.js'
import { frame_period, settle_prime_flip_head } from './kms-flip.js'
import { wait_renderer, prime_ready } from './render-wait.js'
import { present_kms_heads } from './head-present.js'

const EINVAL = 22
const FLIP_WAIT_FRAMES = 4
const EXPORT_BUFFERS = 3
const the_error = (error) => error

const pointer_of = (state) => {
  const pointer = state.input?.pointer
  return pointer === undefined ? null : { x: Math.round(pointer.x), y: Math.round(pointer.y) }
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
  backend.firstFrame = false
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
    backend.kms.fbId = front
    backend.scanoutFb = front
    backend.firstFrame = false
    backend.flipFallbacks = (backend.flipFallbacks ?? 0) + 1
    return null
  }
  return new Error(`dominux: PAGE_FLIP crtc=${kms.crtcId}: ${result.message}`)
}

export const present_cpu = async (target, rects) => {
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

const close_export_images = async (images) => {
  if (images === null || images === undefined || images.length === 0) return null
  const shim = await load_shim()
  for (const image of images) {
    if (Number.isInteger(image.fd) && image.fd >= 0) await shim.close(image.fd).catch(the_error)
  }
  return null
}

const create_export_images = async (vulkan, mode) => {
  const images = []
  for (let index = 0; index < EXPORT_BUFFERS; index++) {
    const image = await Promise.resolve()
      .then(() => create_scanout_image(vulkan, mode_width(mode), mode_height(mode), DRM_FORMAT_XRGB8888))
      .catch(the_error)
    if (image instanceof Error) {
      await close_export_images(images)
      return image
    }
    images.push(image)
  }
  return images
}

const flip_plane = async (target, fbId) => {
  const backend = target.backend
  const kms = backend.kms
  const result = await page_flip(backend.drmFd, kms.crtcId, fbId)
  if (result.ok === true) return true
  if (result.errno !== EINVAL) return new Error(`dominux: PAGE_FLIP crtc=${kms.crtcId}: ${result.message}`)
  const atomic = await atomic_flip(backend.drmFd, {
    crtcId: kms.crtcId,
    planeId: kms.planeId,
    fbId,
    width: kms.width,
    height: kms.height,
  }).catch(the_error)
  if (!(atomic instanceof Error) && atomic.ok === true) return true
  const committed = await commit_plane(target, fbId).catch(the_error)
  if (committed instanceof Error) return committed
  return false
}

const settle_backend_flip = (backend) => {
  const head = primary_head(backend)
  if (head !== null) return settle_prime_flip_head(head)
  if (backend.primeFlipTo === null || backend.primeFlipTo === undefined) return null
  backend.primeFront = backend.primeFlipTo
  backend.kms.fbId = backend.exportFbs[backend.primeFront]
  backend.primeFlipTo = null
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
  backend.firstFrame = false
  return null
}

const prime_stale = (backend) =>
  Date.now() - (backend.primeAwaitAt ?? 0) > frame_period(backend) * FLIP_WAIT_FRAMES

const defer_prime = (backend, index, first) => {
  backend.primeAwait = { index, first }
  backend.primeAwaitAt = Date.now()
  trace('prime/wait', () => ({ index, first }))
  return null
}

const commit_prime = async (target, index) => {
  const backend = target.backend
  const ready = await prime_ready(backend.renderer).catch(the_error)
  if (ready instanceof Error) return ready
  return ready === true ? flip_prime(target, index) : defer_prime(backend, index, false)
}

const commit_first = async (target, index) => {
  const backend = target.backend
  const committed = await commit_plane(target, backend.exportFbs[index]).catch(the_error)
  if (committed instanceof Error) return committed
  backend.kms.fbId = backend.exportFbs[index]
  backend.primeFront = index
  backend.modeSet = true
  backend.firstFrame = false
  backend.scanoutFb = backend.kms.fbId
  backend.cursorAt = pointer_of(target)
  const now = Date.now() * 1000
  target.flipDone?.(target, index, current_msc(target, now), now)
  return null
}

export const flush_prime_await = async (target) => {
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

export const present_prime = async (target) => {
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

export const readback_pending = (target) => (target.pendingReadbacks?.length ?? 0) > 0

export const compose_for_readback = async (target) => {
  const backend = target.backend
  if (backend.direct !== null && backend.direct !== undefined) await sync_direct_content(target, backend.direct)
  compose(target)
  return null
}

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
  if (backend === null || backend === undefined) return null
  if (backend.multihead === true) {
    if (readback_pending(target) === true) {
      await compose_for_readback(target)
      backend.sceneDirty = false
      return null
    }
    const result = await present_kms_heads(target, compose_and_present)
    if (result instanceof Error && backend.composeErrorLogged !== true) {
      backend.composeErrorLogged = true
      console.error(`dominux: composition failed: ${result.message}`)
    }
    return result
  }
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
    settle_backend_flip(backend)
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
  const first = backend.modeSet !== true || backend.firstFrame === true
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


