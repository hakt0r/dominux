import { normalize_uuid } from '../sdp/uuid.js'
import { encode_uuid, decode_uuid_bytes } from '../att/uuid.js'

export const normalize_gatt_uuid = (value) => normalize_uuid(value)

export const uuid_text = (value) => normalize_uuid(value)

export const uuid_to_bytes = (value) => encode_uuid(value)

export const uuid_from_bytes = (bytes, offset = 0, size = bytes.length - offset) =>
  decode_uuid_bytes(bytes, offset, size)

export const same_uuid = (left, right) => {
  const a = normalize_uuid(left)
  const b = normalize_uuid(right)
  return a !== null && b !== null && a === b
}
