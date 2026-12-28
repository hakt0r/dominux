import { normalize_uuid, uuid_width } from '../sdp/uuid.js'

const BASE_SUFFIX = '-0000-1000-8000-00805f9b34fb'

const bytes_to_hex = (bytes) =>
  [...bytes].map((value) => value.toString(16).padStart(2, '0')).join('')

const hex_to_bytes = (hex) => {
  const out = new Uint8Array(hex.length / 2)
  for (let index = 0; index < out.length; index += 1) {
    out[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16)
  }
  return out
}

export const uuid16_full = (value) =>
  `${(Number(value) >>> 0).toString(16).padStart(8, '0')}${BASE_SUFFIX}`

const normalized_hex = (value) => {
  const normalized = typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint'
    ? normalize_uuid(value)
    : null
  return normalized === null ? null : normalized.replace(/-/g, '')
}

export const encode_uuid = (value) => {
  const hex = normalized_hex(value)
  if (hex === null) return new Error('att: invalid UUID')
  if (uuid_width(value) === 2) {
    const number = Number.parseInt(hex.slice(4, 8), 16)
    return Uint8Array.of(number & 0xff, (number >>> 8) & 0xff)
  }
  return hex_to_bytes(hex).reverse()
}

export const encode_uuid_width = (value, width) => {
  const hex = normalized_hex(value)
  if (hex === null) return new Error('att: invalid UUID')
  if (width === 2) {
    if (uuid_width(value) !== 2) return new Error('att: UUID is not 16-bit')
    const number = Number.parseInt(hex.slice(4, 8), 16)
    return Uint8Array.of(number & 0xff, (number >>> 8) & 0xff)
  }
  return hex_to_bytes(hex).reverse()
}

export const decode_uuid_bytes = (bytes, offset = 0, size = bytes.length - offset) => {
  if (!(bytes instanceof Uint8Array)) return new Error('att: expected a Uint8Array')
  if (size === 2) {
    const number = bytes[offset] | (bytes[offset + 1] << 8)
    return uuid16_full(number)
  }
  if (size === 16) {
    const hex = bytes_to_hex(bytes.subarray(offset, offset + 16).slice().reverse())
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  }
  return new Error(`att: invalid UUID size ${size}`)
}

export const decode_uuid_value = (bytes) => decode_uuid_bytes(bytes, 0, bytes.length)
