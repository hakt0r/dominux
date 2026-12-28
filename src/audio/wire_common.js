import { is_object, is_u32 } from './guards.js'
export { is_object, is_u32 }
export const ok = (value, next) => ({ ok: true, value, next })
export const partial = () => ({ ok: false, partial: true })
export const failure_for = (prefix) => (message) => ({
  ok: false,
  partial: false,
  error: new Error(`${prefix}: ${message}`),
})
export const concat_bytes = (left, right) => {
  if (left.length === 0) return right.slice()
  if (right.length === 0) return left
  const out = new Uint8Array(left.length + right.length)
  out.set(left)
  out.set(right, left.length)
  return out
}
export const concat_chunks = (chunks, total) => {
  const out = new Uint8Array(total)
  let at = 0
  for (const chunk of chunks) {
    out.set(chunk, at)
    at += chunk.length
  }
  return out
}
export const read_u32_be = (bytes, at) =>
  ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0
export const write_u32_be = (bytes, at, value) => {
  bytes[at] = (value >>> 24) & 0xff
  bytes[at + 1] = (value >>> 16) & 0xff
  bytes[at + 2] = (value >>> 8) & 0xff
  bytes[at + 3] = value & 0xff
}
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER)
const MIN_SAFE = BigInt(Number.MIN_SAFE_INTEGER)
export const narrow_safe = (value) => (value >= MIN_SAFE && value <= MAX_SAFE ? Number(value) : value)
