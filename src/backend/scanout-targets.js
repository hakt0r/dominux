// scanout-targets — KMS-native dumb buffers imported into Vulkan as render
// targets. The CRTC scans a local GEM object; Vulkan renders straight into it.

import {
  add_fb2,
  create_dumb,
  gem_close,
  prime_handle_to_fd,
  rm_fb,
  DRM_FORMAT_MOD_LINEAR,
  DRM_FORMAT_XRGB8888,
} from './drm.js'
import { import_dmabuf } from './vkimage.js'
import { load_shim } from './shim.js'

const the_error = (error) => error

const dispose_one = async (shim, fd, image, fbId) => {
  if (image?.fd >= 0) await shim.close(image.fd).catch(the_error)
  if (image?.dumb !== undefined && image.dumb !== null) {
    await shim.munmap(image.dumb.mapPtr, image.dumb.size).catch(the_error)
    await gem_close(fd, image.dumb.handle).catch(the_error)
  } else if (image?.gemHandle > 0) {
    await gem_close(fd, image.gemHandle).catch(the_error)
  }
  if (fbId > 0) await rm_fb(fd, fbId).catch(the_error)
}

export const dispose_scanout_targets = async (fd, images, fbs, renderer = null) => {
  if (!Array.isArray(images) || images.length === 0) return null
  const shim = await load_shim()
  for (let index = 0; index < images.length; index++) {
    const image = images[index]
    if (renderer !== null && typeof renderer.free_image === 'function') renderer.free_image(image)
    await dispose_one(shim, fd, image, fbs?.[index] ?? 0)
  }
  return null
}

const allocate_one = async (drm, vulkan, width, height) => {
  const shim = await load_shim()
  const dumb = await create_dumb(drm.fd, width, height, 32)
  const fbId = await add_fb2(drm.fd, { handle: dumb.handle, pitch: dumb.pitch }, width, height,
    DRM_FORMAT_XRGB8888, DRM_FORMAT_MOD_LINEAR)
  const fd = await prime_handle_to_fd(drm.fd, dumb.handle)
  if (!(fd >= 0)) {
    await dispose_one(shim, drm.fd, { dumb }, fbId)
    return new Error('dominux: cannot export scanout dumb buffer')
  }
  const image = await import_dmabuf(vulkan, fd, width, height, dumb.pitch, DRM_FORMAT_XRGB8888, 0n, 0n).catch(the_error)
  await shim.close(fd).catch(the_error)
  if (image instanceof Error) {
    await dispose_one(shim, drm.fd, { dumb }, fbId)
    return image
  }
  image.dumb = dumb
  image.scanout = true
  return { image, fbId }
}

export const create_scanout_targets = async (drm, vulkan, width, height, count) => {
  const images = []
  const fbs = []
  for (let index = 0; index < count; index++) {
    const allocated = await allocate_one(drm, vulkan, width, height).catch(the_error)
    if (allocated instanceof Error) {
      await dispose_scanout_targets(drm.fd, images, fbs)
      return allocated
    }
    images.push(allocated.image)
    fbs.push(allocated.fbId)
  }
  return { images, fbs }
}
