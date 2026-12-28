// Linux UAPI struct fields are little-endian; pointer fields are poked separately after the bytes are written.
import { isPointer, pointerHandle } from 'rt:ffi'
import { load_shim, read_bytes, write_bytes } from './shim.js'
const decoder = new TextDecoder()
export const addr = (value) => {
  if (value == null) return 0n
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
  const bytes = new Uint8Array(view.buffer, view.byteOffset + offset, length), end = bytes.indexOf(0)
  return decoder.decode(end < 0 ? bytes : bytes.subarray(0, end))
}
const put_name = (bytes, offset, length, name) => {
  bytes.set(new TextEncoder().encode(name ?? '').subarray(0, length - 1), offset)
}
export const put = (view, type, offset, value) => {
  if (type === 'u32') view.setUint32(offset, value ?? 0, true)
  if (type === 'i32') view.setInt32(offset, value ?? 0, true)
  if (type === 'u16') view.setUint16(offset, value ?? 0, true)
  if (type === 'i16') view.setInt16(offset, value ?? 0, true)
  if (type === 'u64') view.setBigUint64(offset, BigInt(value ?? 0), true)
  if (type === 'f32') view.setFloat32(offset, value ?? 0, true)
  if (type === 'ptr') view.setBigUint64(offset, 0n, true)
}
export const get = (view, type, offset) => {
  if (type === 'u32') return view.getUint32(offset, true)
  if (type === 'i32') return view.getInt32(offset, true)
  if (type === 'u16') return view.getUint16(offset, true)
  if (type === 'i16') return view.getInt16(offset, true)
  return Number(view.getBigUint64(offset, true))
}
export const fill_struct = (bytes, layout, base, rows) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (const [type, field, value] of rows) {
    const offset = base + (layout[field] ?? field)
    if (type === 'str') put_name(bytes, offset, layout.nameBytes ?? 32, value)
    else put(view, type, offset, value)
  }
  return bytes
}
export const write_struct = async (ptr, layout, rows, extra = null) => {
  const pointers = []
  const bytes = build(layout.size, (view, bytes_out) => {
    for (const [type, field, value] of rows) {
      const offset = layout[field] ?? field
      if (type === 'ptr') pointers.push([offset, value])
      else if (type === 'str') put_name(bytes_out, offset, layout.nameBytes ?? 32, value)
      else put(view, type, offset, value)
    }
  })
  if (extra !== null) extra(bytes)
  await emit(ptr, bytes)
  if (pointers.length > 0) await poke_fields(await load_shim(), ptr, pointers)
  return ptr
}
export const read_at = (view, layout, base, rows) => {
  const out = {}
  for (const [name, type, field] of rows) {
    const offset = base + (layout[field] ?? field)
    out[name] = type === 'str' ? text_at(view, offset, layout.nameBytes ?? 32) : get(view, type, offset)
  }
  return out
}
export const read_struct = async (ptr, layout, rows) => read_at(await view_of(ptr, layout.size), layout, 0, rows)
