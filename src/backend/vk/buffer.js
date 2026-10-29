// buffer — host-visible staging, vertex and readback buffers. vkMapMemory
// returns a raw address through an out parameter; dx_peek_ptr re-interns it as
// an opaque FFI pointer, which is how JS gets at the mapped bytes.

import { NULL, read_bytes, write_bytes } from '../shim.js'
import * as V from '../vkstructs.js'
import { BUFFER_CREATE, write_buffer_create } from './transfer.js'
import { entry, check, read_u64, choose_memory_type } from './abi.js'
import { MEMORY_HOST_VISIBLE, MEMORY_HOST_COHERENT } from './consts.js'

export const create_buffer = async (renderer, size, usage) => {
  const ctx = renderer.ctx
  const shim = renderer.shim
  const info = await shim.alloc(BUFFER_CREATE.size)
  await write_buffer_create(info, { size: BigInt(size), usage })
  const create = await entry(ctx, 'vkCreateBuffer', 'i32(i64, ptr, ptr, ptr)')
  const out = await shim.alloc(8)
  check(await create(ctx.device, info, NULL, out), 'vkCreateBuffer')
  const handle = await read_u64(out)
  const memory = await allocate(renderer, handle)
  const ptr = await map(renderer, memory.handle, memory.bytes)
  return { handle, memory: memory.handle, bytes: memory.bytes, ptr, size }
}

const allocate = async (renderer, buffer) => {
  const ctx = renderer.ctx
  const shim = renderer.shim
  const requirements = await shim.alloc(V.MEMORY_REQUIREMENTS.size)
  const getRequirements = await entry(ctx, 'vkGetBufferMemoryRequirements', 'void(i64, i64, ptr)')
  await getRequirements(ctx.device, buffer, requirements)
  const limits = await V.read_memory_requirements(requirements)
  const typeIndex = choose_memory_type(ctx.memoryProperties, limits.bits, MEMORY_HOST_VISIBLE | MEMORY_HOST_COHERENT)
  if (typeIndex < 0) throw new Error('dominux: no host-visible memory type for a staging buffer')
  const allocateInfo = await shim.alloc(V.MEMORY_ALLOCATE.size)
  await V.write_memory_allocate(allocateInfo, { pNext: null, bytes: limits.bytes, typeIndex })
  const out = await shim.alloc(8)
  const alloc = await entry(ctx, 'vkAllocateMemory', 'i32(i64, ptr, ptr, ptr)')
  check(await alloc(ctx.device, allocateInfo, NULL, out), 'vkAllocateMemory')
  const handle = await read_u64(out)
  const bind = await entry(ctx, 'vkBindBufferMemory', 'i32(i64, i64, i64, i64)')
  check(await bind(ctx.device, buffer, handle, 0n), 'vkBindBufferMemory')
  return { handle, bytes: Number(limits.bytes) }
}

const map = async (renderer, memory, size) => {
  const ctx = renderer.ctx
  const shim = renderer.shim
  const out = await shim.alloc(8)
  const call = await entry(ctx, 'vkMapMemory', 'i32(i64, i64, i64, i64, i32, ptr)')
  check(await call(ctx.device, memory, 0n, BigInt(size), 0, out), 'vkMapMemory')
  const ptr = await shim.peek_ptr(out, 0)
  await shim.free(out)
  return ptr
}

export const write_buffer = async (buffer, bytes) => {
  await write_bytes(buffer.ptr, bytes)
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
