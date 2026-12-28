import { bytes_to_hex } from '../../bytes.js'
import { normalize_uuid, uuid_width } from '../sdp/uuid.js'
const BASE_SUFFIX = '-0000-1000-8000-00805f9b34fb'
const hex_to_bytes = (hex) => Uint8Array.from({ length: hex.length / 2 }, (_, index) => Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16))
export const uuid16_full = (value) => `${(Number(value) >>> 0).toString(16).padStart(8, '0')}${BASE_SUFFIX}`
const normalized_hex = (value) => { if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') return null
  const normalized = normalize_uuid(value)
  return normalized === null ? null : normalized.replace(/-/g, '') }
const uuid16_bytes = (hex) => { const number = Number.parseInt(hex.slice(4, 8), 16)
  return Uint8Array.of(number & 0xff, (number >>> 8) & 0xff) }
export const encode_uuid = (value) => { const hex = normalized_hex(value)
  if (hex === null) return new Error('att: invalid UUID')
  return uuid_width(value) === 2 ? uuid16_bytes(hex) : hex_to_bytes(hex).reverse() }
export const encode_uuid_width = (value, width) => { const hex = normalized_hex(value)
  if (hex === null) return new Error('att: invalid UUID')
  if (width === 2 && uuid_width(value) !== 2) return new Error('att: UUID is not 16-bit')
  return width === 2 ? uuid16_bytes(hex) : hex_to_bytes(hex).reverse() }
export const decode_uuid_bytes = (bytes, offset = 0, size = bytes.length - offset) => { if (!(bytes instanceof Uint8Array)) return new Error('att: expected a Uint8Array')
  if (size === 2) return uuid16_full(bytes[offset] | (bytes[offset + 1] << 8))
  if (size === 16) { const hex = bytes_to_hex(bytes.subarray(offset, offset + 16).slice().reverse())
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}` }
  return new Error(`att: invalid UUID size ${size}`) }
