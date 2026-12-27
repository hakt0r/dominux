// scanout-targets — KMS-native dumb buffers imported into Vulkan as render
// targets. The CRTC scans a local GEM object; Vulkan renders straight into it.

import {
  add_fb2,
  create_dumb,
  gem_close,
  prime_fd_to_handle,
  prime_handle_to_fd,
  rm_fb,
  DRM_FORMAT_MOD_LINEAR,
  DRM_FORMAT_XRGB8888,
} from './drm.js'
import {
  create_scanout_image,
  import_dmabuf,
  IMAGE_TILING_DRM_MODIFIER,
  SCANOUT_USAGE,
} from './vkimage.js'
import { load_shim } from './shim.js'

const the_error = (error) => error
const attempt = (task) => Promise.resolve().then(task).catch(the_error)

const DEFAULT_OPS = Object.freeze({
  add_fb2,
  create_dumb,
  create_scanout_image,
  gem_close,
  import_dmabuf,
  load_shim,
  prime_fd_to_handle,
  prime_handle_to_fd,
  rm_fb,
})

const SCANOUT_IMPORT = Object.freeze({
  usage: SCANOUT_USAGE,
  tiling: IMAGE_TILING_DRM_MODIFIER,
  checkStride: true,
})

const ops_of = (options) => ({ ...DEFAULT_OPS, ...(options ?? {}) })

const close_fd = async (shim, fd) => {
  if (!(fd >= 0)) return null
  await attempt(() => shim.close(fd))
  return null
}

const dispose_one = async (shim, fd, image, fbId, ops) => {
  if (image?.fd >= 0) await close_fd(shim, image.fd)
  if (image?.dumb !== undefined && image.dumb !== null) {
    await attempt(() => shim.munmap(image.dumb.mapPtr, image.dumb.size))
    await attempt(() => ops.gem_close(fd, image.dumb.handle))
  } else if (image?.gemHandle > 0) {
    await attempt(() => ops.gem_close(fd, image.gemHandle))
  }
  if (fbId > 0) await attempt(() => ops.rm_fb(fd, fbId))
  return null
}

export const dispose_scanout_targets = async (fd, images, fbs, renderer = null, options = {}) => {
  if (!Array.isArray(images) || images.length === 0) return null
  const ops = ops_of(options)
  const shim = await ops.load_shim()
  for (let index = 0; index < images.length; index++) {
    const image = images[index]
    if (renderer !== null && typeof renderer.free_image === 'function') renderer.free_image(image)
    await dispose_one(shim, fd, image, fbs?.[index] ?? 0, ops)
  }
  return null
}

const import_scanout = (vulkan, fd, width, height, stride, ops) =>
  attempt(() => ops.import_dmabuf(vulkan, fd, width, height, stride, DRM_FORMAT_XRGB8888, 0n, 0n, SCANOUT_IMPORT))

const scanout_fallback = async (shim, drm, vulkan, width, height, ops) => {
  const image = await attempt(() => ops.create_scanout_image(vulkan, width, height, DRM_FORMAT_XRGB8888))
  if (image instanceof Error) return image
  if (image === null || image === undefined) return new Error('dominux: fallback scanout image unavailable')
  const handle = await attempt(() => ops.prime_fd_to_handle(drm.fd, image.fd))
  if (handle instanceof Error || !(handle > 0)) {
    await close_fd(shim, image.fd)
    return handle instanceof Error ? handle : new Error('dominux: cannot import the fallback scanout fd')
  }
  const fbId = await attempt(() => ops.add_fb2(drm.fd, { handle, pitch: image.stride }, width, height,
    DRM_FORMAT_XRGB8888, DRM_FORMAT_MOD_LINEAR))
  if (fbId instanceof Error || !(fbId > 0)) {
    await attempt(() => ops.gem_close(drm.fd, handle))
    await close_fd(shim, image.fd)
    return fbId instanceof Error ? fbId : new Error('dominux: cannot add the fallback scanout framebuffer')
  }
  image.gemHandle = handle
  image.scanout = true
  image.fallback = true
  return { image, fbId }
}

const allocate_one = async (shim, drm, vulkan, width, height, ops) => {
  const dumb = await attempt(() => ops.create_dumb(drm.fd, width, height, 32))
  if (dumb instanceof Error) return dumb
  const fbId = await attempt(() => ops.add_fb2(drm.fd, { handle: dumb.handle, pitch: dumb.pitch }, width, height,
    DRM_FORMAT_XRGB8888, DRM_FORMAT_MOD_LINEAR))
  if (fbId instanceof Error || !(fbId > 0)) {
    await attempt(() => ops.gem_close(drm.fd, dumb.handle))
    return fbId instanceof Error ? fbId : new Error('dominux: cannot add the scanout framebuffer')
  }
  const fd = await attempt(() => ops.prime_handle_to_fd(drm.fd, dumb.handle))
  if (!(fd >= 0)) {
    await dispose_one(shim, drm.fd, { dumb }, fbId, ops)
    return new Error('dominux: cannot export scanout dumb buffer')
  }
  const image = await import_scanout(vulkan, fd, width, height, dumb.pitch, ops)
  await close_fd(shim, fd)
  if (image instanceof Error) {
    await dispose_one(shim, drm.fd, { dumb }, fbId, ops)
    return scanout_fallback(shim, drm, vulkan, width, height, ops)
  }
  image.dumb = dumb
  image.scanout = true
  return { image, fbId }
}

export const create_scanout_targets = async (drm, vulkan, width, height, count, options = {}) => {
  const ops = ops_of(options)
  const shim = await ops.load_shim()
  const images = []
  const fbs = []
  for (let index = 0; index < count; index++) {
    const allocated = await allocate_one(shim, drm, vulkan, width, height, ops)
    if (allocated instanceof Error) {
      await dispose_scanout_targets(drm.fd, images, fbs, null, options)
      return allocated
    }
    images.push(allocated.image)
    fbs.push(allocated.fbId)
  }
  return { images, fbs }
}
