import { decode_array_entries, decode_body, encode_body, encode_value } from './codec.js'
import {
  validate_bus_name,
  validate_error_name,
  validate_interface_name,
  validate_member_name,
  validate_object_path,
  validate_signature,
} from './validate.js'

const LITTLE_ENDIAN = 0x6c
const BIG_ENDIAN = 0x42
const FIXED_HEADER = 16
const PROTOCOL_VERSION = 1

export const MAX_MESSAGE_LENGTH = 1 << 27
export const DEFAULT_MAX_MESSAGE_LENGTH = 32 * 1024 * 1024

export const MESSAGE_TYPES = Object.freeze({
  1: 'method_call',
  2: 'method_return',
  3: 'error',
  4: 'signal',
})

const TYPE_CODES = Object.freeze({
  method_call: 1,
  method_return: 2,
  error: 3,
  signal: 4,
})

const FIELD_CODES = Object.freeze({
  path: 1,
  interface: 2,
  member: 3,
  errorName: 4,
  replySerial: 5,
  destination: 6,
  sender: 7,
  signature: 8,
  unixFds: 9,
})

const FIELD_SIGNATURES = Object.freeze({
  1: 'o',
  2: 's',
  3: 's',
  4: 's',
  5: 'u',
  6: 's',
  7: 's',
  8: 'g',
  9: 'u',
})

const FIELD_NAMES = Object.freeze({
  1: 'path',
  2: 'interface',
  3: 'member',
  4: 'errorName',
  5: 'replySerial',
  6: 'destination',
  7: 'sender',
  8: 'signature',
  9: 'unixFds',
})

const FIELD_RULES = Object.freeze({
  method_call: {
    required: ['path', 'member'],
    forbidden: ['errorName', 'replySerial'],
  },
  signal: {
    required: ['path', 'interface', 'member'],
    forbidden: ['errorName', 'replySerial'],
  },
  method_return: {
    required: ['replySerial'],
    forbidden: ['errorName', 'path', 'interface', 'member'],
  },
  error: {
    required: ['errorName', 'replySerial'],
    forbidden: ['path', 'interface', 'member'],
  },
})

const ENDIANNESS = Object.freeze({
  [LITTLE_ENDIAN]: true,
  [BIG_ENDIAN]: false,
})

const align8 = (value) => Math.ceil(value / 8) * 8

const as_error = (error) => (error instanceof Error ? error : new Error(String(error)))

const little_of = (byte) => (byte in ENDIANNESS ? ENDIANNESS[byte] : null)

export const resolve_max_length = (value) => {
  const requested = typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : DEFAULT_MAX_MESSAGE_LENGTH
  return Math.min(requested, MAX_MESSAGE_LENGTH)
}

const header_entries = (message) => {
  const entries = []
  for (const [name, code] of Object.entries(FIELD_CODES)) {
    const value = message[name]
    if (value === null || value === undefined) continue
    if (name === 'signature' && value === '') continue
    entries.push([code, { signature: FIELD_SIGNATURES[code], value }])
  }
  return entries
}

export const build_message = (options = {}) => {
  const {
    type,
    serial = 0,
    flags = 0,
    littleEndian = true,
    signature = '',
    body = [],
  } = options
  const type_code = TYPE_CODES[type]
  if (type_code === undefined) throw new Error(`dbus: unknown message type ${JSON.stringify(type)}`)
  const body_bytes = encode_body(signature, body, littleEndian)
  const field_array = encode_value('a(yv)', header_entries(options), littleEndian)
  const fields_length = field_array.length - 8
  const body_start = align8(FIXED_HEADER + fields_length)
  const out = new Uint8Array(body_start + body_bytes.length)
  const view = new DataView(out.buffer)
  out[0] = littleEndian ? LITTLE_ENDIAN : BIG_ENDIAN
  out[1] = type_code
  out[2] = flags & 0xff
  out[3] = PROTOCOL_VERSION
  view.setUint32(4, body_bytes.length, littleEndian)
  view.setUint32(8, serial >>> 0, littleEndian)
  view.setUint32(12, fields_length, littleEndian)
  out.set(field_array.subarray(8), FIXED_HEADER)
  out.set(body_bytes, body_start)
  return out
}

export const peek_header = (bytes, options = {}) => {
  if (!(bytes instanceof Uint8Array)) return new Error('dbus: message must be a Uint8Array')
  if (bytes.length < FIXED_HEADER) return new Error('dbus: truncated message header')
  const little = little_of(bytes[0])
  if (little === null) return new Error('dbus: unknown byte order')
  const type_code = bytes[1]
  const type = MESSAGE_TYPES[type_code]
  if (type === undefined) return new Error(`dbus: unknown message type ${type_code}`)
  if (bytes[3] !== PROTOCOL_VERSION) return new Error(`dbus: unsupported protocol version ${bytes[3]}`)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const body_length = view.getUint32(4, little)
  const serial = view.getUint32(8, little)
  if (serial === 0) return new Error('dbus: message serial must be nonzero')
  const fields_length = view.getUint32(12, little)
  const body_start = align8(FIXED_HEADER + fields_length)
  const total_length = body_start + body_length
  const requested = options.maxLength ?? options.max_length
  const max_length = resolve_max_length(requested)
  if (total_length > max_length) return new Error(`dbus: message length ${total_length} exceeds maximum ${max_length}`)
  return {
    littleEndian: little,
    type,
    typeCode: type_code,
    flags: bytes[2],
    version: bytes[3],
    serial,
    bodyLength: body_length,
    fieldsLength: fields_length,
    fieldsOffset: FIXED_HEADER,
    bodyOffset: body_start,
    totalLength: total_length,
  }
}

export const message_length = (bytes, options = {}) => {
  const header = peek_header(bytes, options)
  if (header instanceof Error) return null
  return bytes.length < header.totalLength ? null : header.totalLength
}

const validate_field_value = (name, value) => {
  switch (name) {
    case 'path': return validate_object_path(value)
    case 'interface': return validate_interface_name(value)
    case 'member': return validate_member_name(value)
    case 'errorName': return validate_error_name(value)
    case 'replySerial':
      return Number.isInteger(value) && value !== 0 ? null : new Error('dbus: replySerial must be a nonzero integer')
    case 'destination':
    case 'sender': return validate_bus_name(value)
    case 'signature': return validate_signature(value)
    case 'unixFds':
      return Number.isInteger(value) && value >= 0 ? null : new Error('dbus: unixFds must be a non-negative integer')
    default: return null
  }
}

const parse_fields = (entries) => {
  const fields = {}
  const seen = new Set()
  for (const entry of entries) {
    const [code, variant] = entry.value
    const name = FIELD_NAMES[code]
    if (name === undefined) continue
    if (seen.has(code)) return new Error(`dbus: duplicate header field ${name}`)
    seen.add(code)
    if (variant.signature !== FIELD_SIGNATURES[code]) {
      return new Error(`dbus: header field ${name} must have signature ${FIELD_SIGNATURES[code]}`)
    }
    const error = validate_field_value(name, variant.value)
    if (error instanceof Error) return error
    fields[name] = variant.value
  }
  return fields
}

const validate_fields_for_type = (type, fields) => {
  const rules = FIELD_RULES[type]
  for (const name of rules.required) {
    if (fields[name] === undefined) return new Error(`dbus: ${type} message requires the ${name} header field`)
  }
  for (const name of rules.forbidden) {
    if (fields[name] !== undefined) return new Error(`dbus: ${type} message must not have the ${name} header field`)
  }
  return null
}

export const parse_message = (bytes, options = {}) => {
  if (!(bytes instanceof Uint8Array)) return new Error('dbus: message must be a Uint8Array')
  const header = peek_header(bytes, options)
  if (header instanceof Error) return header
  if (bytes.length < header.totalLength) return new Error('dbus: truncated message body')
  const fields_end = FIXED_HEADER + header.fieldsLength
  const entries = decode_array_entries('(yv)', bytes.subarray(FIXED_HEADER, fields_end), header.littleEndian)
  if (entries instanceof Error) return as_error(entries)
  const fields = parse_fields(entries)
  if (fields instanceof Error) return fields
  const field_error = validate_fields_for_type(header.type, fields)
  if (field_error instanceof Error) return field_error
  const signature = fields.signature ?? ''
  const signature_error = validate_signature(signature)
  if (signature_error instanceof Error) return signature_error
  const raw_body = bytes.subarray(header.bodyOffset, header.bodyOffset + header.bodyLength)
  const body = decode_body(signature, raw_body, header.littleEndian)
  if (body instanceof Error) return as_error(body)
  return {
    type: header.type,
    flags: header.flags,
    serial: header.serial,
    fields,
    signature,
    body,
    littleEndian: header.littleEndian,
    rawBody: raw_body,
    header,
  }
}

const concat_chunks = (chunks, length) => {
  if (chunks.length === 1) return chunks[0]
  const out = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

const sender_entry = (sender, littleEndian) =>
  encode_value('(yv)', [FIELD_CODES.sender, { signature: 's', value: sender }], littleEndian)

const rebuild_fields = (entries, sender, littleEndian) => {
  const pieces = []
  let length = 0
  let replaced = false
  const add = (chunk) => {
    const pad = (8 - (length % 8)) % 8
    if (pad > 0) {
      pieces.push(new Uint8Array(pad))
      length += pad
    }
    pieces.push(chunk)
    length += chunk.length
  }
  const replacement = sender_entry(sender, littleEndian)
  for (const entry of entries) {
    if (entry.value[0] === FIELD_CODES.sender) {
      if (!replaced) add(replacement)
      replaced = true
      continue
    }
    add(entry.raw)
  }
  if (!replaced) add(replacement)
  return concat_chunks(pieces, length)
}

export const replace_sender = (bytes, sender, options = {}) => {
  const sender_error = validate_bus_name(sender)
  if (sender_error instanceof Error) return sender_error
  const message = parse_message(bytes, options)
  if (message instanceof Error) return message
  const header = message.header
  const fields_end = FIXED_HEADER + header.fieldsLength
  const entries = decode_array_entries('(yv)', bytes.subarray(FIXED_HEADER, fields_end), header.littleEndian)
  if (entries instanceof Error) return as_error(entries)
  const fields = rebuild_fields(entries, sender, header.littleEndian)
  const body_start = align8(FIXED_HEADER + fields.length)
  const out = new Uint8Array(body_start + header.bodyLength)
  out.set(bytes.subarray(0, FIXED_HEADER), 0)
  new DataView(out.buffer).setUint32(12, fields.length, header.littleEndian)
  out.set(fields, FIXED_HEADER)
  out.set(bytes.subarray(header.bodyOffset, header.bodyOffset + header.bodyLength), body_start)
  return out
}
