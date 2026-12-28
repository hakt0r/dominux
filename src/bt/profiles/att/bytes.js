export const as_bytes = (value) => {
  if (value instanceof Uint8Array) return value
  if (Array.isArray(value)) return Uint8Array.from(value)
  return null
}

export const concat = (parts) => {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

export const u16le = (value) => Uint8Array.of(value & 0xff, (value >>> 8) & 0xff)

export const read_u16le = (bytes, offset) => bytes[offset] | (bytes[offset + 1] << 8)

export const check_u16 = (value, name) => {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) {
    return new Error(`att: ${name} out of range`)
  }
  return null
}

export const check_handle = (value) => {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) {
    return new Error('att: handle out of range')
  }
  return null
}
