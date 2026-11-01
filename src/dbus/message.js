import { decode_array_body, decode_body, encode_body, encode_value, valid_signature } from './codec.js'

const LITTLE_ENDIAN = 0x6c
const BIG_ENDIAN = 0x42
const FIXED_HEADER = 16
const PROTOCOL_VERSION = 1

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

const ENDIANNESS = Object.freeze({
  [LITTLE_ENDIAN]: true,
  [BIG_ENDIAN]: false,
})

const align8 = (value) => Math.ceil(value / 8) * 8

const as_error = (error) => (error instanceof Error ? error : new Error(String(error)))

const little_of = (byte) => (byte in ENDIANNESS ? ENDIANNESS[byte] : null)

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

export const message_length = (bytes) => {
  if (!(bytes instanceof Uint8Array) || bytes.length < FIXED_HEADER) return null
  const little = little_of(bytes[0])
  if (little === null) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const fields_length = view.getUint32(12, little)
  const body_length = view.getUint32(4, little)
  const total = align8(FIXED_HEADER + fields_length) + body_length
  if (total < FIXED_HEADER) return null
  return bytes.length < total ? null : total
}

export const parse_message = (bytes) => {
  if (!(bytes instanceof Uint8Array)) return new Error('dbus: message must be a Uint8Array')
  if (bytes.length < FIXED_HEADER) return new Error('dbus: truncated message header')
  const little = little_of(bytes[0])
  if (little === null) return new Error('dbus: unknown byte order')
  const type = MESSAGE_TYPES[bytes[1]]
  if (type === undefined) return new Error(`dbus: unknown message type ${bytes[1]}`)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const body_length = view.getUint32(4, little)
  const serial = view.getUint32(8, little)
  const fields_length = view.getUint32(12, little)
  const fields_end = FIXED_HEADER + fields_length
  const body_start = align8(fields_end)
  const total = body_start + body_length
  if (bytes.length < total) return new Error('dbus: truncated message body')
  const raw_fields = decode_array_body('(yv)', bytes.subarray(FIXED_HEADER, fields_end), little)
  if (raw_fields instanceof Error) return as_error(raw_fields)
  const fields = fields_of(raw_fields)
  const signature = fields.signature ?? ''
  if (!valid_signature(signature)) return new Error(`dbus: invalid body signature ${JSON.stringify(signature)}`)
  const body = decode_body(signature, bytes.subarray(body_start, body_start + body_length), little)
  if (body instanceof Error) return as_error(body)
  return { type, flags: bytes[2], serial, fields, signature, body, littleEndian: little }
}

const fields_of = (entries) => {
  const fields = {}
  for (const [code, variant] of entries) {
    const name = FIELD_NAMES[code]
    if (name === undefined) continue
    fields[name] = variant.value
  }
  return fields
}
