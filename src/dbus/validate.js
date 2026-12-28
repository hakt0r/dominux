import { as_error } from '../async.js'
import { MAX_SIGNATURE_LENGTH, parse_signature } from './signature.js'
export const MAX_NAME_LENGTH = 255
const NAMED = /^[A-Za-z_][A-Za-z0-9_-]*$/
const UNIQUE = /^[A-Za-z0-9_-]+$/
const INTERFACE = /^[A-Za-z_][A-Za-z0-9_]*$/
const PATH = /^[A-Za-z0-9_]+$/
const DECODER = new TextDecoder('utf-8')
const invalid = (kind, value) => new Error(`dbus: invalid ${kind} ${JSON.stringify(value)}`)
const shape = (kind, name, pattern, minimum) => {
  if (typeof name !== 'string' || name === '' || name.length > MAX_NAME_LENGTH || name.includes('\0')) {
    return invalid(kind, name)
  }
  const parts = name.split('.')
  return parts.length < minimum || parts.some((part) => !pattern.test(part)) ? invalid(kind, name) : null
}
const colon_is_error = (kind, name) => typeof name === 'string' && name.startsWith(':') ? invalid(kind, name) : null
export const validate_well_known_name = (name) => colon_is_error('bus name', name) ?? shape('bus name', name, NAMED, 2)
export const validate_unique_name = (name) => {
  if (typeof name !== 'string' || !name.startsWith(':') || name.length > MAX_NAME_LENGTH) {
    return invalid('unique name', name)
  }
  return shape('unique name', name.slice(1), UNIQUE, 2)
}
export const validate_bus_name = (
  name,
) => (typeof name === 'string' && name.startsWith(':') ? validate_unique_name(name) : validate_well_known_name(name))
export const validate_bus_namespace = (name) =>
  colon_is_error('bus namespace', name) ?? shape('bus namespace', name, NAMED, 1)
export const validate_object_path = (path) => {
  if (typeof path !== 'string' || path === '' || path[0] !== '/' || path.includes('\0')) {
    return invalid('object path', path)
  }
  if (path === '/') return null
  return path.slice(1).split('/').some((part) => !PATH.test(part)) ? invalid('object path', path) : null
}
export const validate_interface_name = (name) =>
  colon_is_error('interface name', name) ?? shape('interface name', name, INTERFACE, 2)
export const validate_member_name = (name) => {
  if (typeof name !== 'string' || name === '' || name.length > MAX_NAME_LENGTH || !INTERFACE.test(name)) {
    return invalid('member name', name)
  }
  return null
}
export const validate_error_name = (name) =>
  colon_is_error('error name', name) ?? shape('error name', name, INTERFACE, 2)
export const validate_signature = (signature) => {
  if (typeof signature !== 'string') return invalid('signature', signature)
  if (signature.length > MAX_SIGNATURE_LENGTH) return new Error('dbus: signature too long')
  if (signature.includes('\0')) return invalid('signature', signature)
  try {
    parse_signature(signature)
    return null
  } catch (error) {
    return as_error(error)
  }
}
const valid_utf8 = (bytes) => {
  for (let index = 0; index < bytes.length;) {
    const byte = bytes[index]
    if (byte <= 0x7f) {
      index += 1
      continue
    }
    const size = byte >= 0xc2 && byte <= 0xdf
      ? 2
      : byte >= 0xe0 && byte <= 0xef
      ? 3
      : byte >= 0xf0 && byte <= 0xf4
      ? 4
      : 0
    if (size === 0 || index + size > bytes.length) return false
    const second = bytes[index + 1]
    if ((second & 0xc0) !== 0x80) return false
    if (size >= 3 && (bytes[index + 2] & 0xc0) !== 0x80) return false
    if (size === 4 && (bytes[index + 3] & 0xc0) !== 0x80) return false
    if (byte === 0xe0 && second < 0xa0) return false
    if (byte === 0xed && second > 0x9f) return false
    if (byte === 0xf0 && second < 0x90) return false
    if (byte === 0xf4 && second > 0x8f) return false
    index += size
  }
  return true
}
export const decode_utf8 = (bytes) => {
  if (!(bytes instanceof Uint8Array)) return new Error('dbus: UTF-8 input must be a Uint8Array')
  if (bytes.includes(0)) return new Error('dbus: string contains an embedded NUL')
  return valid_utf8(bytes) ? DECODER.decode(bytes) : new Error('dbus: string is not valid UTF-8')
}
export const validate_utf8 = (bytes) => {
  const text = decode_utf8(bytes)
  return text instanceof Error ? text : null
}
