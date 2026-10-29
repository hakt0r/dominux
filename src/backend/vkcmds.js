// vkcmds — command-buffer, barrier, blit, clear and submit structs.

import { write_bytes } from './shim.js'
import { put, write } from './vkbase.js'
import { ST } from './vkbase.js'

export const IMAGE_MEMORY_BARRIER = Object.freeze({
  size: 72, sType: 0, pNext: 8, srcAccess: 16, dstAccess: 20, oldLayout: 24, newLayout: 28,
  srcQueue: 32, dstQueue: 36, image: 40, range: 48,
})
export const SUBRESOURCE_RANGE = Object.freeze({ size: 20, aspect: 0, baseMip: 4, levelCount: 8, baseLayer: 12, layerCount: 16 })
export const SUBRESOURCE_LAYERS = Object.freeze({ size: 16, aspect: 0, mip: 4, baseLayer: 8, layerCount: 12 })
export const OFFSET3D = Object.freeze({ size: 12, x: 0, y: 4, z: 8 })
export const IMAGE_BLIT = Object.freeze({ size: 80, srcLayers: 0, srcOffsets: 16, dstLayers: 40, dstOffsets: 56 })
export const COMMAND_POOL_CREATE = Object.freeze({ size: 24, sType: 0, pNext: 8, flags: 16, family: 20 })
export const COMMAND_BUFFER_ALLOCATE = Object.freeze({ size: 32, sType: 0, pNext: 8, pool: 16, level: 24, count: 28 })
export const COMMAND_BUFFER_BEGIN = Object.freeze({ size: 32, sType: 0, pNext: 8, flags: 16, inheritance: 24 })
export const SUBMIT_INFO = Object.freeze({
  size: 72, sType: 0, pNext: 8, waitCount: 16, waitSemaphores: 24, waitStages: 32,
  bufferCount: 40, buffers: 48, signalCount: 56, signalSemaphores: 64,
})
export const FENCE_CREATE = Object.freeze({ size: 24, sType: 0, pNext: 8, flags: 16 })
export const CLEAR_COLOR = Object.freeze({ size: 16 })
export const IMAGE_SUBRESOURCE = Object.freeze({ size: 12, aspect: 0, mip: 4, array: 8 })

const fill_range = (view, base, range) => {
  put(view, 'u32', base + SUBRESOURCE_RANGE.aspect, range?.aspect ?? 1)
  put(view, 'u32', base + SUBRESOURCE_RANGE.baseMip, range?.baseMip ?? 0)
  put(view, 'u32', base + SUBRESOURCE_RANGE.levelCount, range?.levelCount ?? 1)
  put(view, 'u32', base + SUBRESOURCE_RANGE.baseLayer, range?.baseLayer ?? 0)
  put(view, 'u32', base + SUBRESOURCE_RANGE.layerCount, range?.layerCount ?? 1)
}

const fill_layers = (view, base, layers) => {
  put(view, 'u32', base + SUBRESOURCE_LAYERS.aspect, layers?.aspect ?? 1)
  put(view, 'u32', base + SUBRESOURCE_LAYERS.mip, layers?.mip ?? 0)
  put(view, 'u32', base + SUBRESOURCE_LAYERS.baseLayer, layers?.baseLayer ?? 0)
  put(view, 'u32', base + SUBRESOURCE_LAYERS.layerCount, layers?.layerCount ?? 1)
}

const fill_offset = (view, base, offset) => {
  put(view, 'i32', base + OFFSET3D.x, offset?.x ?? 0)
  put(view, 'i32', base + OFFSET3D.y, offset?.y ?? 0)
  put(view, 'i32', base + OFFSET3D.z, offset?.z ?? 0)
}

export const write_image_barrier = async (ptr, barrier) => {
  const bytes = new Uint8Array(IMAGE_MEMORY_BARRIER.size)
  const view = new DataView(bytes.buffer)
  put(view, 'u32', IMAGE_MEMORY_BARRIER.sType, ST.imageMemoryBarrier)
  put(view, 'ptr', IMAGE_MEMORY_BARRIER.pNext, null)
  put(view, 'u32', IMAGE_MEMORY_BARRIER.srcAccess, barrier.srcAccess ?? 0)
  put(view, 'u32', IMAGE_MEMORY_BARRIER.dstAccess, barrier.dstAccess ?? 0)
  put(view, 'i32', IMAGE_MEMORY_BARRIER.oldLayout, barrier.oldLayout)
  put(view, 'i32', IMAGE_MEMORY_BARRIER.newLayout, barrier.newLayout)
  put(view, 'u32', IMAGE_MEMORY_BARRIER.srcQueue, 0xffffffff)
  put(view, 'u32', IMAGE_MEMORY_BARRIER.dstQueue, 0xffffffff)
  put(view, 'u64', IMAGE_MEMORY_BARRIER.image, barrier.image)
  fill_range(view, IMAGE_MEMORY_BARRIER.range, barrier.range)
  await write_bytes(ptr, bytes)
  return ptr
}

export const write_image_blit = async (ptr, blit) => {
  const bytes = new Uint8Array(IMAGE_BLIT.size)
  const view = new DataView(bytes.buffer)
  fill_layers(view, IMAGE_BLIT.srcLayers, blit.srcLayers)
  fill_offset(view, IMAGE_BLIT.srcOffsets, blit.src?.[0])
  fill_offset(view, IMAGE_BLIT.srcOffsets + OFFSET3D.size, blit.src?.[1])
  fill_layers(view, IMAGE_BLIT.dstLayers, blit.dstLayers)
  fill_offset(view, IMAGE_BLIT.dstOffsets, blit.dst?.[0])
  fill_offset(view, IMAGE_BLIT.dstOffsets + OFFSET3D.size, blit.dst?.[1])
  await write_bytes(ptr, bytes)
  return ptr
}

export const write_image_subresource = (ptr, res) =>
  write(ptr, IMAGE_SUBRESOURCE.size, [
    ['u32', IMAGE_SUBRESOURCE.aspect, res?.aspect ?? 1],
    ['u32', IMAGE_SUBRESOURCE.mip, res?.mip ?? 0],
    ['u32', IMAGE_SUBRESOURCE.array, res?.array ?? 0],
  ])

export const write_subresource_range = async (ptr, range) => {
  const bytes = new Uint8Array(SUBRESOURCE_RANGE.size)
  fill_range(new DataView(bytes.buffer), 0, range)
  await write_bytes(ptr, bytes)
  return ptr
}

export const write_command_pool_create = (ptr, family) =>
  write(ptr, COMMAND_POOL_CREATE.size, [
    ['u32', COMMAND_POOL_CREATE.sType, ST.commandPoolCreate],
    ['ptr', COMMAND_POOL_CREATE.pNext, null],
    ['u32', COMMAND_POOL_CREATE.flags, 0x2],
    ['u32', COMMAND_POOL_CREATE.family, family],
  ])

export const write_command_buffer_allocate = (ptr, pool) =>
  write(ptr, COMMAND_BUFFER_ALLOCATE.size, [
    ['u32', COMMAND_BUFFER_ALLOCATE.sType, ST.commandBufferAllocate],
    ['ptr', COMMAND_BUFFER_ALLOCATE.pNext, null],
    ['u64', COMMAND_BUFFER_ALLOCATE.pool, pool],
    ['u32', COMMAND_BUFFER_ALLOCATE.level, 0],
    ['u32', COMMAND_BUFFER_ALLOCATE.count, 1],
  ])

export const write_command_buffer_begin = (ptr) =>
  write(ptr, COMMAND_BUFFER_BEGIN.size, [
    ['u32', COMMAND_BUFFER_BEGIN.sType, ST.commandBufferBegin],
    ['ptr', COMMAND_BUFFER_BEGIN.pNext, null],
    ['u32', COMMAND_BUFFER_BEGIN.flags, 1],
    ['ptr', COMMAND_BUFFER_BEGIN.inheritance, null],
  ])

export const write_submit_info = (ptr, commandBuffer) =>
  write(ptr, SUBMIT_INFO.size, [
    ['u32', SUBMIT_INFO.sType, ST.submitInfo],
    ['ptr', SUBMIT_INFO.pNext, null],
    ['u32', SUBMIT_INFO.waitCount, 0],
    ['ptr', SUBMIT_INFO.waitSemaphores, null],
    ['ptr', SUBMIT_INFO.waitStages, null],
    ['u32', SUBMIT_INFO.bufferCount, 1],
    ['ptr', SUBMIT_INFO.buffers, commandBuffer],
    ['u32', SUBMIT_INFO.signalCount, 0],
    ['ptr', SUBMIT_INFO.signalSemaphores, null],
  ])

export const write_fence_create = (ptr) =>
  write(ptr, FENCE_CREATE.size, [
    ['u32', FENCE_CREATE.sType, ST.fenceCreate],
    ['ptr', FENCE_CREATE.pNext, null],
    ['u32', FENCE_CREATE.flags, 0],
  ])

export const write_clear_color = async (ptr, argb) => {
  const bytes = new Uint8Array(CLEAR_COLOR.size)
  const view = new DataView(bytes.buffer)
  put(view, 'f32', 0, ((argb >>> 16) & 0xff) / 255)
  put(view, 'f32', 4, ((argb >>> 8) & 0xff) / 255)
  put(view, 'f32', 8, (argb & 0xff) / 255)
  put(view, 'f32', 12, ((argb >>> 24) & 0xff) / 255)
  await write_bytes(ptr, bytes)
  return ptr
}
