// abi — entry-point resolution, small reads/writes and colour conversion.

import { read_bytes, write_bytes } from '../shim.js'
import { BYTES_PER_PIXEL } from './consts.js'

export const entry = async (ctx, name, signature) => {
  const callable = await ctx.loader.resolve(ctx.instance, name, signature)
  if (callable === null) throw new Error(`dominux: Vulkan entry point ${name} is unavailable`)
  return callable
}

export const check = (result, label) => {
  if (result !== 0) throw new Error(`dominux: ${label} failed (VkResult ${result})`)
  return result
}

export const read_u64 = async (ptr) => {
  const bytes = await read_bytes(ptr, 8)
  return new DataView(bytes.buffer, bytes.byteOffset, 8).getBigUint64(0, true)
}

export const read_u32 = async (ptr) => {
  const bytes = await read_bytes(ptr, 4)
  return new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true)
}

export const u64_array = async (shim, values) => {
  const ptr = await shim.alloc(Math.max(8, values.length * 8))
  const bytes = new Uint8Array(Math.max(8, values.length * 8))
  const view = new DataView(bytes.buffer)
  values.forEach((value, index) => view.setBigUint64(index * 8, BigInt(value), true))
  await write_bytes(ptr, bytes)
  return ptr
}

export const u32_array = async (shim, values) => {
  const ptr = await shim.alloc(Math.max(4, values.length * 4))
  const bytes = new Uint8Array(Math.max(4, values.length * 4))
  const view = new DataView(bytes.buffer)
  values.forEach((value, index) => view.setUint32(index * 4, value, true))
  await write_bytes(ptr, bytes)
  return ptr
}

export const cstring = async (shim, text) => {
  const bytes = new TextEncoder().encode(`${text}\0`)
  const ptr = await shim.alloc(bytes.length)
  await write_bytes(ptr, bytes)
  return ptr
}

const is_record = (value) => value !== null && typeof value === 'object'

export const color_floats = (color) => {
  if (is_record(color)) return [color.r ?? 0, color.g ?? 0, color.b ?? 0, color.a ?? 1]
  const argb = color ?? 0
  return [
    ((argb >>> 16) & 0xff) / 255,
    ((argb >>> 8) & 0xff) / 255,
    (argb & 0xff) / 255,
    ((argb >>> 24) & 0xff) / 255,
  ]
}

export const bytes_per_pixel = (format) => BYTES_PER_PIXEL[format] ?? 4

export const choose_memory_type = (properties, bits, required) => {
  for (let index = 0; index < properties.types.length; index++) {
    if ((bits & (1 << index)) === 0) continue
    if ((properties.types[index].flags & required) !== required) continue
    return index
  }
  return -1
}
