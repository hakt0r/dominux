import { SDP_BASE_TAIL } from './constants.js'

export const bytes_to_hex = (bytes) =>
  [...bytes].map((value) => value.toString(16).padStart(2, '0')).join('')

export const hex_to_bytes = (hex) => {
  if (typeof hex !== 'string' || hex.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(hex)) return new Error('sdp: invalid hex')
  const out = new Uint8Array(hex.length / 2)
  for (let index = 0; index < out.length; index += 1) {
    out[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16)
  }
  return out
}

export const uuid16 = (value) => `${(Number(value) >>> 0).toString(16).padStart(8, '0')}${SDP_BASE_TAIL}`
export const uuid32 = (value) => `${(Number(value) >>> 0).toString(16).padStart(8, '0')}${SDP_BASE_TAIL}`

export const decode_uuid_bytes = (bytes) => {
  if (bytes.length === 2) return uuid16((bytes[0] << 8) | bytes[1])
  if (bytes.length === 4) {
    return uuid32(((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0)
  }
  if (bytes.length === 16) {
    const hex = bytes_to_hex(bytes)
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  }
  return null
}

export const normalize_uuid = (value) => {
  if (typeof value === 'number' || typeof value === 'bigint') return uuid16(value)
  if (value instanceof Uint8Array) return decode_uuid_bytes(value)
  if (typeof value !== 'string') return null
  const text = value.trim().toLowerCase().replace(/[{}]/g, '')
  const hex = text.replace(/-/g, '')
  if (!/^[0-9a-f]+$/.test(hex)) return null
  if (hex.length === 4) return uuid16(Number.parseInt(hex, 16))
  if (hex.length === 8) return `${hex}${SDP_BASE_TAIL}`
  if (hex.length !== 32) return null
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export const uuid_hex = (value) => {
  const normalized = normalize_uuid(value)
  return normalized === null ? null : normalized.replace(/-/g, '')
}

const bluetooth_base_prefix = (hex) => hex.endsWith('00001000800000805f9b34fb')

export const uuid_number = (value) => {
  const hex = uuid_hex(value)
  if (hex === null || !bluetooth_base_prefix(hex)) return null
  const prefix = Number.parseInt(hex.slice(0, 8), 16) >>> 0
  return (prefix & 0xffff0000) === 0 ? (prefix & 0xffff) : prefix
}

export const uuid_width = (value) => {
  const hex = uuid_hex(value)
  if (hex === null) return null
  if (bluetooth_base_prefix(hex)) return hex.startsWith('0000') ? 2 : 4
  return 16
}

export const has_bluetooth_base_prefix = (hex) => bluetooth_base_prefix(hex)
