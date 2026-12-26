// head-prime — dmabuf scanout target allocation with the plain export-image
// fallback. Kept apart from the head model and KMS commit helpers.

import { load_shim } from './shim.js'
import { mode_width, mode_height } from './head-model.js'
import { DRM_FORMAT_MOD_LINEAR, DRM_FORMAT_XRGB8888, gem_close, rm_fb } from './drm.js'

const EXPORT_BUFFERS = 3
const the_error = (error) => error

const close_fd = async (shim, fd) => {
  if (Number.isInteger(fd) && fd >= 0) await shim.close(fd).catch(the_error)
  return null
}

const close_images = async (images) => {
  if (!Array.isArray(images) || images.length === 0) return null
  const shim = await load_shim()
  for (const image of images) await close_fd(shim, image.fd)
  return null
}

const create_export_images = async (backend, mode, ops) => {
  const images = []
  for (let index = 0; index < EXPORT_BUFFERS; index++) {
    const image = await Promise.resolve()
      .then(() => ops.create_scanout_image(backend.vulkan, mode_width(mode), mode_height(mode), DRM_FORMAT_XRGB8888))
      .catch(the_error)
    if (image instanceof Error || image === null || image === undefined) {
      const failure = image instanceof Error ? image : new Error('dominux: dmabuf scanout image unavailable')
      await close_images(images)
      return failure
    }
    images.push(image)
  }
  return images
}

const release_fallback = async (fd, handles, fbs, ops) => {
  const drop_fb = typeof ops.rm_fb === 'function' ? ops.rm_fb : rm_fb
  const drop_handle = typeof ops.gem_close === 'function' ? ops.gem_close : gem_close
  for (let index = fbs.length - 1; index >= 0; index--) {
    await Promise.resolve().then(() => drop_fb(fd, fbs[index])).catch(the_error)
  }
  for (let index = handles.length - 1; index >= 0; index--) {
    await Promise.resolve().then(() => drop_handle(fd, handles[index])).catch(the_error)
  }
  return null
}

const export_framebuffers = async (fd, images, ops) => {
  const fbs = []
  const handles = []
  for (const image of images) {
    const handle = await Promise.resolve().then(() => ops.prime_fd_to_handle(fd, image.fd)).catch(the_error)
    if (handle instanceof Error) {
      await release_fallback(fd, handles, fbs, ops)
      return handle
    }
    handles.push(handle)
    const fbId = await Promise.resolve()
      .then(() => ops.add_fb2(fd, { handle, pitch: image.stride }, image.width, image.height,
        DRM_FORMAT_XRGB8888, DRM_FORMAT_MOD_LINEAR))
      .catch(the_error)
    if (fbId instanceof Error) {
      await release_fallback(fd, handles, fbs, ops)
      return fbId
    }
    image.gemHandle = handle
    fbs.push(fbId)
  }
  return fbs
}

export const allocate_prime = async (backend, fd, mode, dedicated, ops) => {
  const width = mode_width(mode)
  const height = mode_height(mode)
  const targets = await Promise.resolve()
    .then(() => ops.create_scanout_targets(fd, backend.vulkan, width, height, EXPORT_BUFFERS))
    .catch(the_error)
  let images = null
  let fbs = null
  if (!(targets instanceof Error) && targets !== null && targets !== undefined &&
      Array.isArray(targets.images) && targets.images.length > 0) {
    images = targets.images
    fbs = targets.fbs
  } else {
    images = await create_export_images(backend, mode, ops)
    if (images instanceof Error) return images
    fbs = await export_framebuffers(fd, images, ops)
    if (fbs instanceof Error) {
      await close_images(images)
      return fbs
    }
  }
  const image = dedicated && typeof backend.renderer?.image === 'function'
    ? backend.renderer.image(width, height)
    : null
  return {
    cpuScanout: false,
    exportImages: images,
    exportFbs: fbs,
    primeMissed: images.map(() => []),
    image: image instanceof Error ? null : image,
    ownsImage: dedicated === true && image !== null && !(image instanceof Error),
    fbId: fbs[0],
  }
}
