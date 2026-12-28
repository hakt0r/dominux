// direct — scan a fullscreen client's own dma-buf out of the primary plane.
// Framebuffers are cached per pixmap and only removed after the CRTC has
// flipped away from them, so the kernel never scans freed memory.

import {
  add_fb2,
  rm_fb,
  gem_close,
  prime_fd_to_handle,
  page_flip,
  atomic_flip,
  DRM_FORMAT_XRGB8888,
  DRM_FORMAT_MOD_LINEAR,
} from './drm.js'
import { export_dmabuf } from './vulkan.js'
import { direct_scanout_eligible } from './scanout.js'
import { drawable_image, image_for_pixmap } from '../server/drawables.js'
import { refresh_of_mode } from './vblank.js'
import { multihead_guard } from './head-model.js'
import { with_pin } from './pixmap.js'
import { load_shim } from './shim.js'
import { detach } from '../server/present-source.js'
import { trace } from '../server/trace.js'

const EINVAL = 22
const BYTES_PER_PIXEL = 4
const the_error = (error) => error
const frame_period = (backend) => 1000 / refresh_of_mode(backend.kms?.mode)

const pixmap_stride = (pixmap) => (pixmap.stride > 0 ? pixmap.stride : pixmap.width * BYTES_PER_PIXEL)

const destroy_pixmap_fb = (backend, entry) => {
  if (entry.destroyed === true) return
  entry.destroyed = true
  Promise.resolve()
    .then(() => rm_fb(backend.drmFd, entry.fbId))
    .then(() => gem_close(backend.drmFd, entry.handle))
    .catch(the_error)
}

// A framebuffer holds a reference to the GEM object, so the buffer stays alive
// while it is on screen. The fb may only be removed once the CRTC has flipped
// away from it, which is exactly what scanoutFb tracks.
export const reap_pixmap_fbs = (backend) => {
  if (backend?.pixmapFbs === null || backend?.pixmapFbs === undefined) return null
  for (const entry of backend.pixmapFbs) {
    if (entry.retired !== true || entry.fbId === backend.scanoutFb) continue
    backend.pixmapFbs.delete(entry)
    destroy_pixmap_fb(backend, entry)
  }
}

const retire_pixmap_fb = (backend, entry) => {
  entry.retired = true
  if (entry.fbId !== backend.scanoutFb) reap_pixmap_fbs(backend)
}

const wrap_pixmap_release = (backend, pixmap, entry) => {
  if (pixmap.directWrapped === true) return
  pixmap.directWrapped = true
  const original = typeof pixmap.release === 'function' ? pixmap.release : null
  pixmap.release = () => {
    if (original !== null) original()
    retire_pixmap_fb(backend, entry)
    return null
  }
  if (pixmap.released === true) retire_pixmap_fb(backend, entry)
}

// The client's dma-buf fd is not always importable straight into the KMS
// device (i915 answers EINVAL for some swapchain buffers). The Vulkan image we
// already imported is, so re-export it and import that descriptor instead.
const pixmap_handle = async (state, backend, pixmap) => {
  const direct = await prime_fd_to_handle(backend.drmFd, pixmap.fd).catch(the_error)
  if (!(direct instanceof Error)) return direct
  const image = await with_pin(pixmap, () => image_for_pixmap(state, pixmap)).catch(the_error)
  if (image === null || image === undefined || image instanceof Error) return direct
  const exported = await with_pin(pixmap, () => export_dmabuf(image)).catch(the_error)
  if (exported instanceof Error || !(exported.fd >= 0)) return direct
  const handle = await prime_fd_to_handle(backend.drmFd, exported.fd).catch(the_error)
  const shim = await load_shim().catch(the_error)
  if (!(shim instanceof Error)) await shim.close(exported.fd).catch(the_error)
  return handle
}

const create_pixmap_fb = async (state, backend, pixmap) => {
  const handle = await pixmap_handle(state, backend, pixmap)
  if (handle instanceof Error) return handle
  const fbId = await add_fb2(
    backend.drmFd,
    { handle, pitch: pixmap_stride(pixmap), offset: pixmap.offsets?.[0] ?? 0 },
    pixmap.width,
    pixmap.height,
    DRM_FORMAT_XRGB8888,
    pixmap.modifier ?? DRM_FORMAT_MOD_LINEAR,
  )
  const entry = { fbId, handle, width: pixmap.width, height: pixmap.height, retired: false, destroyed: false }
  pixmap.directFb = entry
  backend.pixmapFbs.add(entry)
  wrap_pixmap_release(backend, pixmap, entry)
  return entry
}

const ensure_pixmap_fb = (state, backend, pixmap) => {
  if (pixmap.directFb !== undefined && pixmap.directFb !== null) return Promise.resolve(pixmap.directFb)
  return with_pin(pixmap, () => create_pixmap_fb(state, backend, pixmap))
}

const direct_flip = async (target, entry) => {
  const backend = target.backend
  const kms = backend.kms
  const result = await page_flip(backend.drmFd, kms.crtcId, entry.fbId)
  if (result.ok === true) return true
  if (result.errno !== EINVAL) {
    backend.lastDirectError = `PAGE_FLIP: ${result.message}`
    return false
  }
  const atomic = await atomic_flip(backend.drmFd, {
    crtcId: kms.crtcId,
    planeId: kms.planeId,
    fbId: entry.fbId,
    width: entry.width,
    height: entry.height,
  }).catch(the_error)
  if (!(atomic instanceof Error) && atomic.ok === true) return true
  backend.lastDirectError = atomic instanceof Error ? atomic.message : `ATOMIC: ${atomic.message}`
  return false
}

const mark_direct_flip = (backend, entry) => {
  backend.directPending = true
  backend.scanoutFb = entry.fbId
  backend.nextFrameAt = Date.now() + frame_period(backend)
  backend.flipIssuedAt = Date.now()
}

const hand_off = (target, source, pixmap) => {
  if (source === null) return null
  if (source.pixmap === pixmap) return source
  target.presentSourceGone?.(target, source)
  return null
}

const apply_direct_flip = async (target, entry, window, pixmap, record = null) => {
  const backend = target.backend
  if (entry.retired === true) return false
  if (direct_scanout_eligible(target, window, pixmap) !== true) return false
  const flipped = await direct_flip(target, entry).catch(the_error)
  if (flipped !== true) return false
  trace('direct', () => ({ window: window.id, pixmap: pixmap.id, modifier: String(pixmap.modifier ?? 0n) }))
  const previous = backend.direct
  if (previous?.source !== null && previous?.source !== undefined) target.presentSourceHeld?.(target, previous.source)
  const source = hand_off(target, detach(window), pixmap)
  backend.direct = {
    fbId: entry.fbId, entry, window: window.id, windowRecord: window,
    pixmap: pixmap.id, pixmapRecord: pixmap, source, record,
  }
  backend.primeStaged = null
  mark_direct_flip(backend, entry)
  if (backend.directLogged !== true) {
    backend.directLogged = true
    console.log(`dominux: direct scanout ${entry.width}x${entry.height} fb=${entry.fbId}`)
  }
  return true
}

const queue_direct = (backend, entry, window, pixmap, record) => {
  if (!Array.isArray(backend.directQueue)) backend.directQueue = []
  backend.directQueue.push({ entry, window, pixmap, record: record ?? null })
  return true
}

export const present_direct = async (target, window, pixmap, record = null) => {
  const backend = target.backend
  if (backend === null || backend === undefined || backend.modeSet !== true) return false
  if (multihead_guard(backend) === true) return false
  if (backend.primeAwait !== null && backend.primeAwait !== undefined) return false
  if (backend.primeStaged !== null && backend.primeStaged !== undefined) return false
  if (direct_scanout_eligible(target, window, pixmap) !== true) return false
  if (backend.direct?.pixmap === pixmap.id && backend.direct?.window === window.id &&
      backend.directPending !== true) {
    return true
  }
  const entry = await ensure_pixmap_fb(target, backend, pixmap).catch(the_error)
  if (entry instanceof Error || entry === undefined) {
    backend.lastDirectError = `ADDFB2: ${entry?.message}`
    if (backend.directLoggedError !== true) {
      backend.directLoggedError = true
      console.log(`dominux: direct scanout failed: ${backend.lastDirectError}`)
    }
    return false
  }
  if (backend.directPending === true || backend.flipPending === true) {
    return queue_direct(backend, entry, window, pixmap, record)
  }
  const applied = await apply_direct_flip(target, entry, window, pixmap, record)
  if (applied !== true && backend.directLoggedError !== true) {
    backend.directLoggedError = true
    console.log(`dominux: direct scanout failed: ${backend.lastDirectError ?? 'unknown'}`)
  }
  return applied
}

const queued_alive = (target, queued) =>
  target.resources.get(queued.window.id) === queued.window &&
  target.resources.get(queued.pixmap.id) === queued.pixmap

export const flush_direct_queue = async (target) => {
  const backend = target.backend
  if (!Array.isArray(backend.directQueue)) backend.directQueue = []
  if (backend.directPending === true || backend.flipPending === true) return null
  if (backend.primeAwait !== null && backend.primeAwait !== undefined) return null
  while (backend.directQueue.length > 0) {
    const queued = backend.directQueue.shift()
    if (!queued_alive(target, queued)) continue
    if (await apply_direct_flip(target, queued.entry, queued.window, queued.pixmap, queued.record)) return null
  }
  return null
}

const upload_pixmap_bytes = async (renderer, destination, pixmap, width, height) => {
  if (typeof renderer.upload !== 'function' || typeof pixmap.read !== 'function') return false
  const frame = await with_pin(pixmap, () => pixmap.read()).catch(the_error)
  if (frame === null || frame === undefined || frame instanceof Error) return false
  const stride = frame.stride > 0 ? frame.stride : pixmap_stride(pixmap)
  if (!(stride >= width * BYTES_PER_PIXEL) || frame.bytes.length < stride * height) return false
  const area = { x: 0, y: 0, width, height, stride, bytes: frame.bytes }
  const uploaded = await Promise.resolve(renderer.upload(destination, area)).catch(the_error)
  return !(uploaded instanceof Error)
}

export const sync_direct_content = async (target, direct) => {
  const window = target.resources.get(direct.window) === direct.windowRecord ? direct.windowRecord : null
  const pixmap = target.resources.get(direct.pixmap) === direct.pixmapRecord ? direct.pixmapRecord : null
  const renderer = target.backend.renderer
  if (window === null || window === undefined || pixmap === null || pixmap === undefined) return null
  if (renderer === null || renderer === undefined) return null
  const destination = drawable_image(target, window)
  if (destination === null || destination === undefined) return null
  const width = Math.min(pixmap.width, window.width, destination.width)
  const height = Math.min(pixmap.height, window.height, destination.height)
  if (!(width > 0) || !(height > 0)) return null
  const image = await with_pin(pixmap, () => image_for_pixmap(target, pixmap)).catch(the_error)
  if (image !== null && image !== undefined && !(image instanceof Error)) {
    const box = { x: 0, y: 0, width: Math.min(width, image.width), height: Math.min(height, image.height) }
    window.painted = true
    renderer.queue({ kind: 'copy', target: destination, image, src: box, dst: box, op: 'src' })
    return null
  }
  if (await upload_pixmap_bytes(renderer, destination, pixmap, width, height)) window.painted = true
  return null
}

export const leave_direct = async (target) => {
  const backend = target.backend
  const direct = backend.direct
  if (direct === null || direct === undefined) return null
  backend.direct = null
  backend.directQueue = []
  if (direct.source !== null && direct.source !== undefined) target.presentSourceHeld?.(target, direct.source)
  await sync_direct_content(target, direct)
  return null
}

export const direct_still_valid = (target, direct) => {
  const window = target.resources.get(direct.window)
  const pixmap = target.resources.get(direct.pixmap)
  if (window !== direct.windowRecord || pixmap !== direct.pixmapRecord) return false
  return direct_scanout_eligible(target, window, pixmap)
}
