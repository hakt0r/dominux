// vkrender — the one-command-buffer compositor: solid fills and image blits into
// the scanout image, submitted once per tick.

import { load_shim, NULL, write_bytes } from './shim.js'
import * as V from './vkstructs.js'
import {
  owned_image,
  IMAGE_TILING_OPTIMAL,
  USAGE_TRANSFER_SRC,
  USAGE_TRANSFER_DST,
  VK_FORMAT_B8G8R8A8_UNORM,
  LAYOUT_UNDEFINED,
  LAYOUT_TRANSFER_SRC,
  LAYOUT_TRANSFER_DST,
} from './vkimage.js'

const PIPELINE_TOP = 0x1
const PIPELINE_TRANSFER = 0x1000
const ACCESS_TRANSFER_READ = 0x800
const ACCESS_TRANSFER_WRITE = 0x1000
const ACCESS_MEMORY_WRITE = 0x2
const FILTER_NEAREST = 0

const entry = async (ctx, name, signature) => {
  const callable = await ctx.loader.resolve(ctx.instance, name, signature)
  if (callable === null) throw new Error(`dominux: Vulkan entry point ${name} is unavailable`)
  return callable
}

const context_of = (state) => state?.backend?.vulkan ?? state?.vulkan ?? null
const target_of = (state) => state?.backend?.scanoutImage ?? state?.scanoutImage ?? null
const renderer_of = (state) => state?.backend?.renderer ?? null

const queue_fill = (renderer, target, rect, color) => {
  renderer.queue({ kind: 'fill', target, x: rect.x, y: rect.y, width: rect.width, height: rect.height, color, op: 'src' })
}

const span = (range, fallback) => {
  if (!Array.isArray(range)) return fallback
  const first = range[0]
  const last = range[1]
  return { x: first.x, y: first.y, width: last.x - first.x, height: last.y - first.y }
}

export const fill_rects = (state, rects) => {
  const renderer = renderer_of(state)
  if (renderer !== null) {
    const target = target_of(state)
    if (target === null) return new Error('dominux: no Vulkan scanout image')
    for (const item of rects) queue_fill(renderer, target, item.rect ?? item, item.color ?? 0xff000000)
    return null
  }
  const ctx = context_of(state)
  if (ctx === null) return new Error('dominux: no Vulkan context')
  for (const item of rects) {
    const rect = item.rect ?? item
    ctx.pendingOps.push({ kind: 'fill', rect, color: item.color ?? 0xff000000 })
  }
  return null
}

export const composite = (state, ops) => {
  const renderer = renderer_of(state)
  if (renderer !== null) {
    const target = target_of(state)
    if (target === null) return new Error('dominux: no Vulkan scanout image')
    for (const op of ops) {
      if (op.image !== undefined) {
        const image = op.image
        renderer.queue({
          kind: 'image', target, image, op: op.op ?? 'over', color: op.color, mask: op.mask,
          src: span(op.src, { x: 0, y: 0, width: image.width, height: image.height }),
          dst: span(op.dst, op.rect ?? { x: 0, y: 0, width: image.width, height: image.height }),
        })
      } else {
        queue_fill(renderer, target, op.rect ?? op, op.color ?? 0xff000000)
      }
    }
    return null
  }
  const ctx = context_of(state)
  if (ctx === null) return new Error('dominux: no Vulkan context')
  for (const op of ops) {
    if (op.image !== undefined) {
      const rect = op.rect ?? { x: 0, y: 0, width: op.image.width, height: op.image.height }
      const src = op.src ?? [{ x: 0, y: 0, z: 0 }, { x: op.image.width, y: op.image.height, z: 1 }]
      const dst = op.dst ?? [{ x: rect.x, y: rect.y, z: 0 }, { x: rect.x + rect.width, y: rect.y + rect.height, z: 1 }]
      ctx.pendingOps.push({ kind: 'blit', image: op.image, src, dst })
    } else {
      ctx.pendingOps.push({ kind: 'fill', rect: op.rect ?? op, color: op.color ?? 0xff000000 })
    }
  }
  return null
}

const barrier = async (ctx, image, oldLayout, newLayout, srcAccess, dstAccess, command) => {
  const shim = await load_shim()
  const ptr = await shim.alloc(V.IMAGE_MEMORY_BARRIER.size)
  await V.write_image_barrier(ptr, { srcAccess, dstAccess, oldLayout, newLayout, image: image.handle })
  const srcStage = oldLayout === LAYOUT_UNDEFINED ? PIPELINE_TOP : PIPELINE_TRANSFER
  await command(ctx.commandBuffer, srcStage, PIPELINE_TRANSFER, 0, 0, NULL, 0, NULL, 1, ptr)
  image.layout = newLayout
}

const solid_image = async (ctx, color, command, clearColor) => {
  const cached = ctx.solidImages.get(color)
  if (cached !== undefined) return cached
  const image = await owned_image(ctx, {
    width: 1, height: 1, format: VK_FORMAT_B8G8R8A8_UNORM,
    tiling: IMAGE_TILING_OPTIMAL, usage: USAGE_TRANSFER_SRC | USAGE_TRANSFER_DST,
  })
  if (image instanceof Error) return image
  const shim = await load_shim()
  await barrier(ctx, image, LAYOUT_UNDEFINED, LAYOUT_TRANSFER_DST, 0, ACCESS_TRANSFER_WRITE, command)
  const colorPtr = await shim.alloc(V.CLEAR_COLOR.size)
  await V.write_clear_color(colorPtr, color)
  const range = await shim.alloc(V.SUBRESOURCE_RANGE.size)
  await V.write_subresource_range(range)
  await clearColor(ctx.commandBuffer, image.handle, LAYOUT_TRANSFER_DST, colorPtr, 1, range)
  await barrier(ctx, image, LAYOUT_TRANSFER_DST, LAYOUT_TRANSFER_SRC, ACCESS_TRANSFER_WRITE, ACCESS_TRANSFER_READ, command)
  ctx.solidImages.set(color, image)
  return image
}

const blit = async (ctx, shim, source, target, offsets, layout) => {
  const region = await shim.alloc(V.IMAGE_BLIT.size)
  await V.write_image_blit(region, offsets)
  const command = await entry(ctx, 'vkCmdBlitImage', 'void(i64, i64, i32, i64, i32, i32, ptr, i32)')
  await command(ctx.commandBuffer, source.handle, layout, target.handle, LAYOUT_TRANSFER_DST, 1, region, FILTER_NEAREST)
}

const record_fill = async (ctx, shim, op, pipeline, clearColor) => {
  const solid = await solid_image(ctx, op.color, pipeline, clearColor)
  if (solid instanceof Error) return solid
  return blit(ctx, shim, solid, ctx.target, {
    src: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 1, z: 1 }],
    dst: [{ x: op.rect.x, y: op.rect.y, z: 0 }, { x: op.rect.x + op.rect.width, y: op.rect.y + op.rect.height, z: 1 }],
  }, LAYOUT_TRANSFER_SRC)
}

const record_blit = async (ctx, shim, op, pipeline) => {
  if (op.image.layout !== LAYOUT_TRANSFER_SRC) {
    const access = op.image.layout === LAYOUT_UNDEFINED ? 0 : ACCESS_MEMORY_WRITE
    await barrier(ctx, op.image, op.image.layout, LAYOUT_TRANSFER_SRC, access, ACCESS_TRANSFER_READ, pipeline)
  }
  return blit(ctx, shim, op.image, ctx.target, { src: op.src, dst: op.dst }, LAYOUT_TRANSFER_SRC)
}

export const present = async (state) => {
  const renderer = renderer_of(state)
  if (renderer !== null) {
    await renderer.flush({ wait: true })
    return null
  }
  const ctx = context_of(state)
  const target = target_of(state)
  if (ctx === null) return new Error('dominux: no Vulkan context')
  if (target === null) return new Error('dominux: no Vulkan scanout image')
  if (ctx.pendingOps.length === 0) return null
  const ops = ctx.pendingOps
  ctx.pendingOps = []
  ctx.target = target
  const shim = await load_shim()
  const reset = await entry(ctx, 'vkResetCommandBuffer', 'i32(i64, i32)')
  const begin = await entry(ctx, 'vkBeginCommandBuffer', 'i32(i64, ptr)')
  const end = await entry(ctx, 'vkEndCommandBuffer', 'i32(i64)')
  const pipeline = await entry(ctx, 'vkCmdPipelineBarrier', 'void(i64, i32, i32, i32, i32, ptr, i32, ptr, i32, ptr)')
  const clearColor = await entry(ctx, 'vkCmdClearColorImage', 'void(i64, i64, i32, ptr, i32, ptr)')
  const beginInfo = await shim.alloc(V.COMMAND_BUFFER_BEGIN.size)
  await V.write_command_buffer_begin(beginInfo)
  await reset(ctx.commandBuffer, 0)
  if ((await begin(ctx.commandBuffer, beginInfo)) !== 0) return new Error('dominux: vkBeginCommandBuffer failed')
  const access = target.layout === LAYOUT_UNDEFINED ? 0 : ACCESS_MEMORY_WRITE
  await barrier(ctx, target, target.layout, LAYOUT_TRANSFER_DST, access, ACCESS_TRANSFER_WRITE, pipeline)
  for (const op of ops) {
    const result = op.kind === 'fill'
      ? await record_fill(ctx, shim, op, pipeline, clearColor)
      : await record_blit(ctx, shim, op, pipeline)
    if (result instanceof Error) return result
  }
  if ((await end(ctx.commandBuffer)) !== 0) return new Error('dominux: vkEndCommandBuffer failed')
  const bufferArray = await shim.alloc(8)
  const fenceArray = await shim.alloc(8)
  const fenceBytes = new Uint8Array(8)
  new DataView(fenceBytes.buffer).setBigUint64(0, ctx.fence, true)
  const bufferBytes = new Uint8Array(8)
  new DataView(bufferBytes.buffer).setBigUint64(0, ctx.commandBuffer, true)
  await write_bytes(bufferArray, bufferBytes)
  await write_bytes(fenceArray, fenceBytes)
  const submitInfo = await shim.alloc(V.SUBMIT_INFO.size)
  await V.write_submit_info(submitInfo, bufferArray)
  const resetFences = await entry(ctx, 'vkResetFences', 'i32(i64, i32, ptr)')
  const submit = await entry(ctx, 'vkQueueSubmit', 'i32(i64, i32, ptr, i64)')
  const wait = await entry(ctx, 'vkWaitForFences', 'i32(i64, i32, ptr, i32, i64)')
  await resetFences(ctx.device, 1, fenceArray)
  if ((await submit(ctx.queue, 1, submitInfo, ctx.fence)) !== 0) return new Error('dominux: vkQueueSubmit failed')
  if ((await wait(ctx.device, 1, fenceArray, 1, 5000000000n)) !== 0) return new Error('dominux: vkWaitForFences timed out')
  return null
}
