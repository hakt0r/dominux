// structs_base — byte-building helpers shared by every struct module.

import { isPointer, pointerHandle } from 'rt:ffi'
import { read_bytes, write_bytes } from './shim.js'

const decoder = new TextDecoder()

export const addr = (value) => {
  if (value === null || value === undefined) return 0n
  if (isPointer(value)) throw new TypeError('dominux: a pointer cannot be encoded as an address; poke it instead')
  return BigInt(value)
}

export const poke_fields = async (shim, ptr, fields) => {
  const live = fields.filter(([, value]) => isPointer(value) && pointerHandle(value) !== 0)
  await Promise.all(live.map(([offset, value]) => shim.poke_ptr(ptr, offset, value)))
}

export const emit = async (ptr, bytes) => {
  await write_bytes(ptr, bytes)
  return ptr
}

export const build = (size, fill) => {
  const bytes = new Uint8Array(size)
  fill(new DataView(bytes.buffer), bytes)
  return bytes
}

export const view_of = async (ptr, size) => {
  const bytes = await read_bytes(ptr, size)
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

export const text_at = (view, offset, length) => {
  const bytes = new Uint8Array(view.buffer, view.byteOffset + offset, length)
  const end = bytes.indexOf(0)
  return decoder.decode(end < 0 ? bytes : bytes.subarray(0, end))
}

export const put_name = (bytes, offset, length, name) => {
  const encoded = new TextEncoder().encode(name ?? '').subarray(0, length - 1)
  bytes.set(encoded, offset)
}
