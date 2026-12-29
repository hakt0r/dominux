import { NULL, read_bytes, write_bytes } from '../shim.js'
import * as V from '../vkstructs.js'
import { BUFFER_CREATE, write_buffer_create } from './transfer.js'
import { check, choose_memory_type, entry, read_u64 } from './abi.js'
import { MEMORY_HOST_CACHED, MEMORY_HOST_COHERENT, MEMORY_HOST_VISIBLE } from './consts.js'
const MAPPED_RANGE_TYPE = 6, MAPPED_RANGE_SIZE = 40, MAPPED_RANGE_MEMORY = 16
const MAPPED_RANGE_OFFSET = 24, MAPPED_RANGE_SIZE_AT = 32, WHOLE_SIZE = 0xffffffffffffffffn
export const create_buffer = async (renderer, size, usage, options = {}) => {
  const ctx = renderer.ctx
  const shim = renderer.shim, info = await shim.alloc(BUFFER_CREATE.size)
  await write_buffer_create(info, { size: BigInt(size), usage })
  const create = await entry(ctx, 'vkCreateBuffer', 'i32(i64, ptr, ptr, ptr)'), out = await shim.alloc(8)
  check(await create(ctx.device, info, NULL, out), 'vkCreateBuffer')
  const handle = await read_u64(out), memory = await allocate(renderer, handle, options.cached === true)
  const ptr = await map(renderer, memory.handle, memory.bytes)
  return {
    handle,
    memory: memory.handle,
    bytes: memory.bytes,
    ptr,
    size,
    renderer,
    coherent: memory.coherent,
  }
}
const memory_type = (properties, bits, cached) => {
  const preferred = cached ? MEMORY_HOST_VISIBLE | MEMORY_HOST_CACHED : MEMORY_HOST_VISIBLE | MEMORY_HOST_COHERENT
  const found = choose_memory_type(properties, bits, preferred)
  return found >= 0 ? found : choose_memory_type(properties, bits, MEMORY_HOST_VISIBLE | MEMORY_HOST_COHERENT)
}
const allocate = async (renderer, buffer, cached) => {
  const ctx = renderer.ctx
  const shim = renderer.shim, requirements = await shim.alloc(V.MEMORY_REQUIREMENTS.size)
  const getRequirements = await entry(ctx, 'vkGetBufferMemoryRequirements', 'void(i64, i64, ptr)')
  await getRequirements(ctx.device, buffer, requirements)
  const limits = await V.read_memory_requirements(requirements)
  const typeIndex = memory_type(ctx.memoryProperties, limits.bits, cached)
  if (typeIndex < 0) throw new Error('dominux: no host-visible memory type for a staging buffer')
  const allocateInfo = await shim.alloc(V.MEMORY_ALLOCATE.size)
  await V.write_memory_allocate(allocateInfo, { pNext: null, bytes: limits.bytes, typeIndex })
  const out = await shim.alloc(8), alloc = await entry(ctx, 'vkAllocateMemory', 'i32(i64, ptr, ptr, ptr)')
  check(await alloc(ctx.device, allocateInfo, NULL, out), 'vkAllocateMemory')
  const handle = await read_u64(out), bind = await entry(ctx, 'vkBindBufferMemory', 'i32(i64, i64, i64, i64)')
  check(await bind(ctx.device, buffer, handle, 0n), 'vkBindBufferMemory')
  const flags = ctx.memoryProperties?.types?.[typeIndex]?.flags ?? MEMORY_HOST_COHERENT
  const coherent = (flags & MEMORY_HOST_COHERENT) === MEMORY_HOST_COHERENT
  return { handle, bytes: Number(limits.bytes), coherent }
}
const mapped_range = async (renderer, buffer) => {
  const bytes = new Uint8Array(MAPPED_RANGE_SIZE), view = new DataView(bytes.buffer)
  view.setUint32(0, MAPPED_RANGE_TYPE, true)
  view.setBigUint64(MAPPED_RANGE_MEMORY, BigInt(buffer.memory), true)
  view.setBigUint64(MAPPED_RANGE_OFFSET, 0n, true)
  view.setBigUint64(MAPPED_RANGE_SIZE_AT, WHOLE_SIZE, true)
  await renderer.shim.write_bytes(renderer.scratch.mappedRange, bytes)
  return renderer.scratch.mappedRange
}
const range_call = async (renderer, name, buffer) => {
  const range = await mapped_range(renderer, buffer)
  const call = await entry(renderer.ctx, name, 'i32(i64, i32, ptr)')
  check(await call(renderer.ctx.device, 1, range), name)
}
export const invalidate_buffer = (renderer, buffer) =>
  buffer.coherent === true || renderer == null
    ? Promise.resolve()
    : range_call(renderer, 'vkInvalidateMappedMemoryRanges', buffer)
export const flush_buffer = (renderer, buffer) =>
  buffer.coherent === true || renderer == null
    ? Promise.resolve()
    : range_call(renderer, 'vkFlushMappedMemoryRanges', buffer)
const map = async (renderer, memory, size) => {
  const ctx = renderer.ctx
  const shim = renderer.shim, out = await shim.alloc(8)
  const call = await entry(ctx, 'vkMapMemory', 'i32(i64, i64, i64, i64, i32, ptr)')
  check(await call(ctx.device, memory, 0n, BigInt(size), 0, out), 'vkMapMemory')
  const ptr = await shim.peek_ptr(out, 0)
  await shim.free(out)
  return ptr
}
// vkMapMemory yields a raw address through an out param; dx_peek_ptr re-interns it as an FFI pointer.
export const write_buffer = async (buffer, bytes) => {
  await write_bytes(buffer.ptr, bytes)
  await flush_buffer(buffer.renderer, buffer)
}
export const read_buffer = (buffer, length) => read_bytes(buffer.ptr, length)
export const free_buffer = async (renderer, buffer) => {
  const ctx = renderer.ctx
  const unmap = await ctx.loader.resolve(ctx.instance, 'vkUnmapMemory', 'void(i64, i64)')
  if (unmap !== null) await unmap(ctx.device, buffer.memory)
  const destroy = await ctx.loader.resolve(ctx.instance, 'vkDestroyBuffer', 'void(i64, i64, ptr)')
  if (destroy !== null) await destroy(ctx.device, buffer.handle, NULL)
  const free = await ctx.loader.resolve(ctx.instance, 'vkFreeMemory', 'void(i64, i64, ptr)')
  if (free !== null) await free(ctx.device, buffer.memory, NULL)
}
