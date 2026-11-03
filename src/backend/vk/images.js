// images — owned render targets and lazily cached views/framebuffers. `image()`
// is synchronous by contract; allocation runs behind `record.ready` and every
// flush settles pending records before recording.

import { NULL } from '../shim.js'
import { owned_image } from '../vkimage.js'
import { entry, check, read_u64 } from './abi.js'
import { write_image_view_create, write_framebuffer_create, IMAGE_VIEW_CREATE, FRAMEBUFFER_CREATE } from './structs.js'
import {
  ASPECT_COLOR,
  VIEW_TYPE_2D,
  FORMAT_B8G8R8A8_UNORM,
  IMAGE_TILING_OPTIMAL,
  USAGE_COLOR_ATTACHMENT,
  USAGE_SAMPLED,
  USAGE_TRANSFER_SRC,
  USAGE_TRANSFER_DST,
  LAYOUT_UNDEFINED,
} from './consts.js'

const RENDER_USAGE = USAGE_TRANSFER_SRC | USAGE_TRANSFER_DST | USAGE_SAMPLED | USAGE_COLOR_ATTACHMENT
const SAMPLE_USAGE = USAGE_TRANSFER_SRC | USAGE_TRANSFER_DST | USAGE_SAMPLED
const the_error = (error) => error

export const create_image = (renderer, width, height, format = FORMAT_B8G8R8A8_UNORM) => {
  if (!(width > 0) || !(height > 0)) return new Error(`dominux: invalid image size ${width}x${height}`)
  const image = {
    handle: null, memory: null, view: null, framebuffer: null,
    width, height, format, layout: LAYOUT_UNDEFINED, owned: true, context: renderer.ctx,
  }
  renderer.images.add(image)
  image.ready = allocate_image(renderer, image, format).then((value) => value, the_error)
  renderer.pendingImages.add(image.ready)
  return image
}

export const settle_images = async (renderer) => {
  if (renderer.pendingImages.size === 0) return
  const pending = [...renderer.pendingImages]
  renderer.pendingImages.clear()
  for (const promise of pending) {
    const outcome = await promise
    if (outcome instanceof Error) throw outcome
  }
}

const allocate_image = async (renderer, image, format) => {
  const image_format = format
  const usage = image_format === FORMAT_B8G8R8A8_UNORM ? RENDER_USAGE : SAMPLE_USAGE
  const created = await owned_image(renderer.ctx, {
    width: image.width, height: image.height, format: image_format, tiling: IMAGE_TILING_OPTIMAL, usage,
  })
  if (created instanceof Error) return created
  image.handle = created.handle
  image.memory = created.memory
  image.destroy = created.destroy
  image.layout = created.layout
  image.view = await create_view(renderer, image)
  if (image_format === FORMAT_B8G8R8A8_UNORM) image.framebuffer = await create_framebuffer(renderer, image)
  return image
}

export const ensure_view = async (renderer, image) => {
  if (image.view !== undefined && image.view !== null) return image.view
  const cached = renderer.views.get(image.handle)
  if (cached !== undefined) return cached
  const view = await create_view(renderer, image)
  renderer.views.set(image.handle, view)
  image.view = view
  return view
}

export const ensure_framebuffer = async (renderer, image) => {
  if (image.framebuffer !== undefined && image.framebuffer !== null) return image.framebuffer
  const cached = renderer.framebuffers.get(image.handle)
  if (cached !== undefined) return cached
  const framebuffer = await create_framebuffer(renderer, image)
  renderer.framebuffers.set(image.handle, framebuffer)
  image.framebuffer = framebuffer
  return framebuffer
}

const create_view = async (renderer, image) => {
  if (image.handle === null || image.handle === undefined || BigInt(image.handle) === 0n) {
    throw new Error('dominux: cannot create a view before the image is allocated')
  }
  const ctx = renderer.ctx
  const shim = renderer.shim
  const info = await shim.alloc(IMAGE_VIEW_CREATE.size)
  await write_image_view_create(info, {
    image: image.handle, viewType: VIEW_TYPE_2D, format: image.format, aspect: ASPECT_COLOR,
  })
  const create = await entry(ctx, 'vkCreateImageView', 'i32(i64, ptr, ptr, ptr)')
  const out = await shim.alloc(8)
  check(await create(ctx.device, info, NULL, out), 'vkCreateImageView')
  return read_u64(out)
}

const create_framebuffer = async (renderer, image) => {
  const ctx = renderer.ctx
  const shim = renderer.shim
  const view = await ensure_view(renderer, image)
  const attachments = await shim.alloc(8)
  const bytes = new Uint8Array(8)
  new DataView(bytes.buffer).setBigUint64(0, view, true)
  await shim.write_bytes(attachments, bytes)
  const info = await shim.alloc(FRAMEBUFFER_CREATE.size)
  await write_framebuffer_create(info, {
    renderPass: renderer.renderPass, count: 1, attachments, width: image.width, height: image.height,
  })
  const create = await entry(ctx, 'vkCreateFramebuffer', 'i32(i64, ptr, ptr, ptr)')
  const out = await shim.alloc(8)
  check(await create(ctx.device, info, NULL, out), 'vkCreateFramebuffer')
  return read_u64(out)
}

const destroy = async (ctx, name, signature, handle) => {
  if (handle === undefined || handle === null) return
  const callable = await ctx.loader.resolve(ctx.instance, name, signature)
  if (callable !== null) await callable(ctx.device, handle, NULL)
}

export const free_image = async (renderer, image) => {
  if (!renderer.images.has(image)) return
  renderer.images.delete(image)
  const outcome = await (image.ready ?? image)
  if (outcome instanceof Error) return
  const ctx = renderer.ctx
  renderer.setCache.clear()
  await destroy(ctx, 'vkDestroyImageView', 'void(i64, i64, ptr)', image.view)
  await destroy(ctx, 'vkDestroyFramebuffer', 'void(i64, i64, ptr)', image.framebuffer)
  renderer.views.delete(image.handle)
  renderer.framebuffers.delete(image.handle)
  image.view = null
  image.framebuffer = null
  if (typeof image.destroy === 'function') await image.destroy(ctx.device, image.handle, NULL)
  const free = await ctx.loader.resolve(ctx.instance, 'vkFreeMemory', 'void(i64, i64, ptr)')
  if (free !== null && image.memory !== undefined && image.memory !== null) await free(ctx.device, image.memory, NULL)
}
