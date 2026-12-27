// dri3-gpu — reads a dma-buf whose descriptor refuses mmap through the
// server's own Vulkan device, next to the software compositor.

import { IMAGE_TILING_DRM_MODIFIER } from './vkimage.js'

const DRM_XRGB8888 = 0x34325258
const DRM_ARGB8888 = 0x34325241
const DMABUF_IMPORT = Object.freeze({ tiling: IMAGE_TILING_DRM_MODIFIER, checkStride: true })
const the_null = () => null
const the_error = (error) => error

const gpu_context = async (state) => {
  if (state.dri3Vk !== undefined) return state.dri3Vk
  state.dri3Vk = null
  const vulkan = await import('./vulkan.js').catch(the_null)
  const renderers = await import('./vk/renderer.js').catch(the_null)
  if (vulkan === null || renderers === null) return null
  const ctx = await vulkan.create_vulkan({}).catch(the_null)
  if (ctx === null) return null
  const renderer = await renderers.create_renderer(ctx).catch(the_null)
  if (renderer === null) {
    await ctx.destroy().catch(the_error)
    return null
  }
  state.dri3Vk = { module: vulkan, vulkan: ctx, renderer }
  return state.dri3Vk
}

export const read_gpu = async (state, record, fd) => {
  const context = await gpu_context(state)
  if (context === null) return null
  if (record.gpu === undefined) {
    const stride = record.stride > 0 ? record.stride : record.width * 4
    const format = (record.depth ?? 24) === 32 ? DRM_ARGB8888 : DRM_XRGB8888
    const modifier = record.modifier ?? 0n
    const offset = BigInt(record.offsets?.[0] ?? 0)
    const image = await context.module.import_dmabuf(
      context.vulkan, fd, record.width, record.height, stride, format, modifier, offset, DMABUF_IMPORT,
    ).catch(the_error)
    record.gpu = image instanceof Error ? null : image
  }
  if (record.gpu === null) return null
  const area = { x: 0, y: 0, width: record.width, height: record.height }
  const bytes = await Promise.resolve(context.renderer.readback(record.gpu, area)).catch(the_error)
  if (bytes instanceof Error || bytes === null || bytes === undefined) return null
  return { bytes, stride: record.width * 4 }
}

export const free_gpu_image = (state, record) => {
  if (record.gpu === undefined || record.gpu === null) return null
  if (state.dri3Vk === undefined || state.dri3Vk === null) return null
  Promise.resolve(state.dri3Vk.renderer.free_image(record.gpu)).catch(the_error)
  record.gpu = null
  return null
}
