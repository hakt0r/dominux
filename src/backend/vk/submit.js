// submit — one command buffer per flush, one queue submit, one fence wait,
// plus synchronous image readback.

import { NULL } from '../shim.js'
import * as V from '../vkstructs.js'
import { entry, check } from './abi.js'
import {
  LAYOUT_UNDEFINED,
  LAYOUT_COLOR_ATTACHMENT_OPTIMAL,
  LAYOUT_TRANSFER_SRC_OPTIMAL,
  LAYOUT_TRANSFER_DST_OPTIMAL,
  USAGE_TRANSFER_DST,
} from './consts.js'
import { write_buffer_image_copy, write_image_copy } from './transfer.js'
import { create_buffer, free_buffer, read_buffer } from './buffer.js'
import { record_upload, record_group, transition } from './frame.js'
import { ensure_pipeline } from './record.js'
import { create_descriptor_pool } from './pipeline.js'
import { settle_images, free_image } from './images.js'

const FENCE_TIMEOUT = 5000000000n
const VK_SUCCESS = 0
const VK_NOT_READY = 1
const the_error = (error) => error

const write_handle = async (renderer, scratch, value) => {
  const bytes = new Uint8Array(8)
  new DataView(bytes.buffer).setBigUint64(0, BigInt(value), true)
  await renderer.shim.write_bytes(scratch, bytes)
}

const wait_fence = async (renderer) => {
  const ctx = renderer.ctx
  const wait = await entry(ctx, 'vkWaitForFences', 'i32(i64, i32, ptr, i32, i64)')
  check(await wait(ctx.device, 1, renderer.scratch.fences, 1, FENCE_TIMEOUT), 'vkWaitForFences')
}

const fence_status = async (renderer) => {
  const ctx = renderer.ctx
  const status = await entry(ctx, 'vkGetFenceStatus', 'i32(i64, i64)')
  return status(ctx.device, renderer.fence)
}

const clamp_region = (box, width, height) => {
  const left = Math.max(0, Math.floor(box.x))
  const top = Math.max(0, Math.floor(box.y))
  const right = Math.min(width, Math.ceil(box.x + box.width))
  const bottom = Math.min(height, Math.ceil(box.y + box.height))
  return right > left && bottom > top ? { x: left, y: top, width: right - left, height: bottom - top } : null
}

const transfer_regions = (transfer, width, height) => {
  const rects = Array.isArray(transfer.rects) && transfer.rects.length > 0
    ? transfer.rects
    : [{ x: 0, y: 0, width, height }]
  return rects.map((box) => clamp_region(box, width, height)).filter((box) => box !== null)
}

const record_transfer = async (renderer, cmd, transfer) => {
  const ctx = renderer.ctx
  const source = transfer.source
  const target = transfer.target
  await transition(renderer, cmd, source, LAYOUT_TRANSFER_SRC_OPTIMAL)
  await transition(renderer, cmd, target, LAYOUT_TRANSFER_DST_OPTIMAL)
  const copy = await entry(ctx, 'vkCmdCopyImage', 'void(i64, i64, i32, i64, i32, i32, ptr)')
  for (const region of transfer_regions(transfer, target.width, target.height)) {
    await write_image_copy(renderer.scratch.imageCopy, {
      width: region.width, height: region.height,
      srcX: region.x, srcY: region.y, dstX: region.x, dstY: region.y,
    })
    await copy(cmd, source.handle, LAYOUT_TRANSFER_SRC_OPTIMAL, target.handle, LAYOUT_TRANSFER_DST_OPTIMAL, 1, renderer.scratch.imageCopy)
  }
}

const references = (op, image) =>
  op.image === image || op.mask === image || op.source === image || op.target === image

// An async upload may still sit in `ops` when a synchronous flush drains the
// free list. Destroying the image out from under it is a use-after-free, so
// defer those images to the next flush.
const drain_frees = async (renderer, images) => {
  for (const image of images) {
    if (renderer.ops.some((op) => references(op, image))) {
      renderer.pendingFrees.add(image)
      continue
    }
    await free_image(renderer, image)
  }
}

const submit = async (renderer, wait) => {
  const ctx = renderer.ctx
  await write_handle(renderer, renderer.scratch.commandBuffers, renderer.commandBuffer)
  await write_handle(renderer, renderer.scratch.fences, renderer.fence)
  await V.write_submit_info(renderer.scratch.submit, renderer.scratch.commandBuffers)
  const resetFences = await entry(ctx, 'vkResetFences', 'i32(i64, i32, ptr)')
  const queueSubmit = await entry(ctx, 'vkQueueSubmit', 'i32(i64, i32, ptr, i64)')
  check(await resetFences(ctx.device, 1, renderer.scratch.fences), 'vkResetFences')
  check(await queueSubmit(ctx.queue, 1, renderer.scratch.submit, renderer.fence), 'vkQueueSubmit')
  if (wait) await wait_fence(renderer)
}

export const settle = async (renderer) => {
  if (!renderer.pending) return
  await wait_fence(renderer)
  for (const buffer of renderer.pendingBuffers) await free_buffer(renderer, buffer)
  renderer.pendingBuffers = []
  renderer.pending = false
}

// The hot path asks the fence instead of sleeping on it: a non-ready fence
// leaves the frame pending and the caller retries on the next loop tick.
export const settle_ready = async (renderer) => {
  if (!renderer.pending) return true
  const status = await fence_status(renderer)
  if (status === VK_NOT_READY) return false
  if (status !== VK_SUCCESS) {
    await settle(renderer)
    return true
  }
  for (const buffer of renderer.pendingBuffers) await free_buffer(renderer, buffer)
  renderer.pendingBuffers = []
  renderer.pending = false
  return true
}

const begin = async (renderer) => {
  const ctx = renderer.ctx
  await V.write_command_buffer_begin(renderer.scratch.begin)
  const reset = await entry(ctx, 'vkResetCommandBuffer', 'i32(i64, i32)')
  const start = await entry(ctx, 'vkBeginCommandBuffer', 'i32(i64, ptr)')
  check(await reset(renderer.commandBuffer, 0), 'vkResetCommandBuffer')
  check(await start(renderer.commandBuffer, renderer.scratch.begin), 'vkBeginCommandBuffer')
  renderer.boundSet = null
  renderer.boundPipeline = null
  renderer.lastScissor = undefined
}

const end = async (renderer) => {
  const finish = await entry(renderer.ctx, 'vkEndCommandBuffer', 'i32(i64)')
  check(await finish(renderer.commandBuffer), 'vkEndCommandBuffer')
}

// Sets outlive a flush: their bindings name a view and the layout it will be in
// at draw time, both stable across frames. Resetting the pool every flush threw
// that away and re-wrote every draw's descriptors; the pool is only reset (and
// the cache dropped) once it has accumulated this many distinct sets.
const SET_CACHE_LIMIT = 1024

export const reset_pool = async (renderer) => {
  if (renderer.setCache.size < SET_CACHE_LIMIT) return
  const ctx = renderer.ctx
  const reset = await entry(ctx, 'vkResetDescriptorPool', 'i32(i64, i64, i32)')
  check(await reset(ctx.device, renderer.descriptorPool, 0), 'vkResetDescriptorPool')
  renderer.setCache.clear()
}

const POOL_EXHAUSTED = -1000069000
const MAX_POOL_SETS = 1 << 20

const pool_exhausted = (error) =>
  typeof error?.message === 'string' && error.message.includes(`VkResult ${POOL_EXHAUSTED}`)

// A frame with more distinct texture/mask binds than the pool holds is a frame
// that can never record; grow the pool instead of wedging every later present.
const grow_pool = async (renderer) => {
  const ctx = renderer.ctx
  const destroy = await entry(ctx, 'vkDestroyDescriptorPool', 'void(i64, i64, ptr)')
  await destroy(ctx.device, renderer.descriptorPool, NULL)
  renderer.poolSets = Math.min(renderer.poolSets * 4, MAX_POOL_SETS)
  renderer.descriptorPool = await create_descriptor_pool(ctx, renderer.shim, renderer.poolSets)
  renderer.setCache.clear()
  return renderer.poolSets
}

const record_once = async (renderer, ops, cleanup) => {
  await reset_pool(renderer)
  for (const op of ops) {
    if (op.kind === 'upload' || op.kind === 'transfer') continue
    await ensure_pipeline(renderer, op)
  }
  await begin(renderer)
  await record_runs(renderer, renderer.commandBuffer, ops, cleanup)
  await end(renderer)
}

const record_frame = async (renderer, ops, cleanup) => {
  for (let attempt = 0; ; attempt++) {
    const recorded = await record_once(renderer, ops, cleanup).then(() => true, the_error)
    if (recorded === true) return
    if (!pool_exhausted(recorded) || attempt >= 2) throw recorded
    await begin(renderer)
    await grow_pool(renderer)
    for (const buffer of cleanup.splice(0)) await free_buffer(renderer, buffer)
  }
}

export const flush_renderer = async (renderer, { wait = true } = {}) => {
  await settle(renderer)
  await settle_images(renderer)
  const ops = renderer.ops
  renderer.ops = []
  if (ops.length === 0) return
  const frees = wait ? [...renderer.pendingFrees] : []
  if (wait) renderer.pendingFrees.clear()
  const cleanup = []
  await record_frame(renderer, ops, cleanup)
  await submit(renderer, wait)
  if (wait) {
    for (const buffer of cleanup) await free_buffer(renderer, buffer)
    await drain_frees(renderer, frees)
    return
  }
  renderer.pending = true
  renderer.pendingBuffers = cleanup
}

const record_runs = async (renderer, cmd, ops, cleanup) => {
  let index = 0
  while (index < ops.length) {
    const op = ops[index]
    if (op.kind === 'upload') {
      await record_upload(renderer, cmd, op, cleanup)
      index += 1
      continue
    }
    if (op.kind === 'transfer') {
      await record_transfer(renderer, cmd, op)
      index += 1
      continue
    }
    const target = op.target
    const run = []
    while (index < ops.length) {
      const next = ops[index]
      if (next.kind === 'upload' || next.kind === 'transfer' || next.target !== target) break
      run.push(next)
      index += 1
    }
    await record_group(renderer, cmd, target, run, cleanup)
  }
}

export const readback_image = async (renderer, image, area) => {
  await flush_renderer(renderer)
  const ctx = renderer.ctx
  const width = area?.width ?? image.width
  const height = area?.height ?? image.height
  const x = area?.x ?? 0
  const y = area?.y ?? 0
  const rowPitch = width * 4
  const buffer = await create_buffer(renderer, rowPitch * height, USAGE_TRANSFER_DST)
  const idle = await entry(ctx, 'vkDeviceWaitIdle', 'i32(i64)')
  check(await idle(ctx.device), 'vkDeviceWaitIdle')
  const previous = image.layout ?? LAYOUT_UNDEFINED
  const restore = previous === LAYOUT_UNDEFINED ? LAYOUT_COLOR_ATTACHMENT_OPTIMAL : previous
  await begin(renderer)
  await transition(renderer, renderer.commandBuffer, image, LAYOUT_TRANSFER_SRC_OPTIMAL)
  await write_buffer_image_copy(renderer.scratch.region, {
    rowLength: 0, x, y, width, height,
  })
  const copy = await entry(ctx, 'vkCmdCopyImageToBuffer', 'void(i64, i64, i32, i64, i32, ptr)')
  await copy(renderer.commandBuffer, image.handle, LAYOUT_TRANSFER_SRC_OPTIMAL, buffer.handle, 1, renderer.scratch.region)
  await transition(renderer, renderer.commandBuffer, image, restore)
  await end(renderer)
  await submit(renderer, true)
  const bytes = await read_buffer(buffer, rowPitch * height)
  const out = new Uint8Array(rowPitch * height)
  out.set(bytes.subarray(0, rowPitch * height))
  await free_buffer(renderer, buffer)
  image.layout = restore
  return out
}
