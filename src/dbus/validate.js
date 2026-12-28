import { MAX_SIGNATURE_LENGTH, parse_signature } from './signature.js'

export const MAX_NAME_LENGTH = 255

const NAMED_ELEMENT = /^[A-Za-z_][A-Za-z0-9_-]*$/
const UNIQUE_ELEMENT = /^[A-Za-z0-9_-]+$/
const INTERFACE_ELEMENT = /^[A-Za-z_][A-Za-z0-9_]*$/
const PATH_ELEMENT = /^[A-Za-z0-9_]+$/
const DECODER = new TextDecoder('utf-8')
const NUL = 0

const as_error = (error) => (error instanceof Error ? error : new Error(String(error)))

const invalid = (kind, value) => new Error(`dbus: invalid ${kind} ${JSON.stringify(value)}`)

const check_name_shape = (kind, name, pattern, minimum_parts) => {
  if (typeof name !== 'string') return invalid(kind, name)
  if (name.length === 0 || name.length > MAX_NAME_LENGTH) return invalid(kind, name)
  if (name.includes('\0')) return invalid(kind, name)
  const parts = name.split('.')
  if (parts.length < minimum_parts) return invalid(kind, name)
  for (const part of parts) if (!pattern.test(part)) return invalid(kind, name)
  return null
}

export const validate_well_known_name = (name) => {
  if (typeof name === 'string' && name.startsWith(':')) return invalid('bus name', name)
  return check_name_shape('bus name', name, NAMED_ELEMENT, 2)
}

export const validate_unique_name = (name) => {
  if (typeof name !== 'string') return invalid('unique name', name)
  if (!name.startsWith(':')) return invalid('unique name', name)
  if (name.length > MAX_NAME_LENGTH) return invalid('unique name', name)
  return check_name_shape('unique name', name.slice(1), UNIQUE_ELEMENT, 2)
}

export const validate_bus_name = (name) => {
  if (typeof name === 'string' && name.startsWith(':')) return validate_unique_name(name)
  return validate_well_known_name(name)
}

export const validate_bus_namespace = (name) => {
  if (typeof name === 'string' && name.startsWith(':')) return invalid('bus namespace', name)
  return check_name_shape('bus namespace', name, NAMED_ELEMENT, 1)
}

export const validate_object_path = (path) => {
  if (typeof path !== 'string') return invalid('object path', path)
  if (path.length === 0 || path[0] !== '/' || path.includes('\0')) return invalid('object path', path)
  if (path === '/') return null
  for (const part of path.slice(1).split('/')) if (!PATH_ELEMENT.test(part)) return invalid('object path', path)
  return null
}

export const validate_interface_name = (name) => {
  if (typeof name === 'string' && name.startsWith(':')) return invalid('interface name', name)
  return check_name_shape('interface name', name, INTERFACE_ELEMENT, 2)
}

export const validate_member_name = (name) => {
  if (typeof name !== 'string') return invalid('member name', name)
  if (name.length === 0 || name.length > MAX_NAME_LENGTH) return invalid('member name', name)
  if (!INTERFACE_ELEMENT.test(name)) return invalid('member name', name)
  return null
}

export const validate_error_name = (name) => {
  if (typeof name === 'string' && name.startsWith(':')) return invalid('error name', name)
  return check_name_shape('error name', name, INTERFACE_ELEMENT, 2)
}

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

const valid_utf8_bytes = (bytes) => {
  let index = 0
  while (index < bytes.length) {
    const byte = bytes[index]
    if (byte <= 0x7f) {
      index += 1
      continue
    }
    if (byte >= 0xc2 && byte <= 0xdf) {
      if (index + 1 >= bytes.length || (bytes[index + 1] & 0xc0) !== 0x80) return false
      index += 2
      continue
    }
    if (byte >= 0xe0 && byte <= 0xef) {
      if (index + 2 >= bytes.length) return false
      const second = bytes[index + 1]
      const third = bytes[index + 2]
      if ((second & 0xc0) !== 0x80 || (third & 0xc0) !== 0x80) return false
      if (byte === 0xe0 && second < 0xa0) return false
      if (byte === 0xed && second > 0x9f) return false
      index += 3
      continue
    }
    if (byte >= 0xf0 && byte <= 0xf4) {
      if (index + 3 >= bytes.length) return false
      const second = bytes[index + 1]
      const third = bytes[index + 2]
      const fourth = bytes[index + 3]
      if ((second & 0xc0) !== 0x80 || (third & 0xc0) !== 0x80 || (fourth & 0xc0) !== 0x80) return false
      if (byte === 0xf0 && second < 0x90) return false
      if (byte === 0xf4 && second > 0x8f) return false
      index += 4
      continue
    }
    return false
  }
  return true
}

export const decode_utf8 = (bytes) => {
  if (!(bytes instanceof Uint8Array)) return new Error('dbus: UTF-8 input must be a Uint8Array')
  if (bytes.includes(NUL)) return new Error('dbus: string contains an embedded NUL')
  if (!valid_utf8_bytes(bytes)) return new Error('dbus: string is not valid UTF-8')
  return DECODER.decode(bytes)
}

export const validate_utf8 = (bytes) => {
  const text = decode_utf8(bytes)
  return text instanceof Error ? text : null
}

