const TEXT_ENCODER = new TextEncoder()
export const EMPTY = new Uint8Array(0)
export const as_bytes = (value) => {
  if (value instanceof Uint8Array) return value
  if (Array.isArray(value)) return Uint8Array.from(value)
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  return null
}
export const text_bytes = (value) => (typeof value === 'string' ? TEXT_ENCODER.encode(value) : as_bytes(value))
export const concat = (parts) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}
export const concat_pair = (left, right) => (left.length === 0 ? right : concat([left, right]))
export const u16be = (value) => Uint8Array.of((value >>> 8) & 0xff, value & 0xff)
export const u32be = (value) =>
  Uint8Array.of((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff)
export const read_u16be = (bytes, offset) => ((bytes[offset] << 8) | bytes[offset + 1]) >>> 0
export const read_u32be = (
  bytes,
  offset,
) => (((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0)
export const u16le = (value) => Uint8Array.of(value & 0xff, (value >>> 8) & 0xff)
export const read_u16le = (bytes, offset) => bytes[offset] | (bytes[offset + 1] << 8)
export const bytes_to_hex = (bytes) => [...bytes].map((value) => value.toString(16).padStart(2, '0')).join('')
export const hex_to_bytes = (hex) => {
  if (typeof hex !== 'string' || hex.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(hex)) return null
  return Uint8Array.from(
    { length: hex.length / 2 },
    (_, index) => Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16),
  )
}
export const check_u16 = (value, name) =>
  Number.isInteger(value) && value >= 0 && value <= 0xffff ? null : new Error(`att: ${name} out of range`)
export const check_handle = (value) => check_u16(value, 'handle')
