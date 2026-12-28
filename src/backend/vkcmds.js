import { ST, write_layout } from './vkbase.js'
export const IMAGE_MEMORY_BARRIER = Object.freeze({
  size: 72,
  sType: 0,
  pNext: 8,
  srcAccess: 16,
  dstAccess: 20,
  oldLayout: 24,
  newLayout: 28,
  srcQueue: 32,
  dstQueue: 36,
  image: 40,
  range: 48,
})
const SUBRESOURCE_RANGE = Object.freeze({
  size: 20,
  aspect: 0,
  baseMip: 4,
  levelCount: 8,
  baseLayer: 12,
  layerCount: 16,
})
export const COMMAND_POOL_CREATE = Object.freeze({ size: 24, sType: 0, pNext: 8, flags: 16, family: 20 })
export const COMMAND_BUFFER_ALLOCATE = Object.freeze({ size: 32, sType: 0, pNext: 8, pool: 16, level: 24, count: 28 })
export const COMMAND_BUFFER_BEGIN = Object.freeze({ size: 32, sType: 0, pNext: 8, flags: 16, inheritance: 24 })
export const SUBMIT_INFO = Object.freeze({
  size: 72,
  sType: 0,
  pNext: 8,
  waitCount: 16,
  waitSemaphores: 24,
  waitStages: 32,
  bufferCount: 40,
  buffers: 48,
  signalCount: 56,
  signalSemaphores: 64,
})
export const FENCE_CREATE = Object.freeze({ size: 24, sType: 0, pNext: 8, flags: 16 })
export const IMAGE_SUBRESOURCE = Object.freeze({ size: 12, aspect: 0, mip: 4, array: 8 })
export const write_image_barrier = (ptr, barrier) =>
  write_layout(ptr, IMAGE_MEMORY_BARRIER, [
    ['u32', 'sType', ST.imageMemoryBarrier],
    ['ptr', 'pNext', null],
    ['u32', 'srcAccess', barrier.srcAccess],
    ['u32', 'dstAccess', barrier.dstAccess],
    ['i32', 'oldLayout', barrier.oldLayout],
    ['i32', 'newLayout', barrier.newLayout],
    ['u32', 'srcQueue', 0xffffffff],
    ['u32', 'dstQueue', 0xffffffff],
    ['u64', 'image', barrier.image],
    ['u32', IMAGE_MEMORY_BARRIER.range + SUBRESOURCE_RANGE.aspect, barrier.range?.aspect ?? 1],
    ['u32', IMAGE_MEMORY_BARRIER.range + SUBRESOURCE_RANGE.baseMip, barrier.range?.baseMip ?? 0],
    ['u32', IMAGE_MEMORY_BARRIER.range + SUBRESOURCE_RANGE.levelCount, barrier.range?.levelCount ?? 1],
    ['u32', IMAGE_MEMORY_BARRIER.range + SUBRESOURCE_RANGE.baseLayer, barrier.range?.baseLayer ?? 0],
    ['u32', IMAGE_MEMORY_BARRIER.range + SUBRESOURCE_RANGE.layerCount, barrier.range?.layerCount ?? 1],
  ])
export const write_image_subresource = (ptr, res) =>
  write_layout(ptr, IMAGE_SUBRESOURCE, [
    ['u32', 'aspect', res?.aspect ?? 1],
    ['u32', 'mip', res?.mip ?? 0],
    ['u32', 'array', res?.array ?? 0],
  ])
export const write_command_pool_create = (ptr, family) =>
  write_layout(ptr, COMMAND_POOL_CREATE, [
    ['u32', 'sType', ST.commandPoolCreate],
    ['ptr', 'pNext', null],
    ['u32', 'flags', 0x2],
    ['u32', 'family', family],
  ])
export const write_command_buffer_allocate = (ptr, pool) =>
  write_layout(ptr, COMMAND_BUFFER_ALLOCATE, [
    ['u32', 'sType', ST.commandBufferAllocate],
    ['ptr', 'pNext', null],
    ['u64', 'pool', pool],
    ['u32', 'level', 0],
    ['u32', 'count', 1],
  ])
export const write_command_buffer_begin = (ptr) =>
  write_layout(ptr, COMMAND_BUFFER_BEGIN, [
    ['u32', 'sType', ST.commandBufferBegin],
    ['ptr', 'pNext', null],
    ['u32', 'flags', 1],
    ['ptr', 'inheritance', null],
  ])
export const write_submit_info = (ptr, commandBuffer) =>
  write_layout(ptr, SUBMIT_INFO, [
    ['u32', 'sType', ST.submitInfo],
    ['ptr', 'pNext', null],
    ['u32', 'waitCount', 0],
    ['ptr', 'waitSemaphores', null],
    ['ptr', 'waitStages', null],
    ['u32', 'bufferCount', 1],
    ['ptr', 'buffers', commandBuffer],
    ['u32', 'signalCount', 0],
    ['ptr', 'signalSemaphores', null],
  ])
export const write_fence_create = (ptr) =>
  write_layout(ptr, FENCE_CREATE, [
    ['u32', 'sType', ST.fenceCreate],
    ['ptr', 'pNext', null],
    ['u32', 'flags', 0],
  ])
