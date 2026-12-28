import {
  OBEX_DEFAULT_PACKET_SIZE, OBEX_FINAL, OBEX_HEADER_NAME, OBEX_OP, OBEX_RESPONSE_NAME,
  OBEX_RESPONSE_MESSAGES, OBEX_VERSION,
} from './constants.js'

const EMPTY = new Uint8Array(0)
const ENCODER = new TextEncoder()

const concat = (parts) => {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

const u16be = (value) => Uint8Array.of((value >>> 8) & 0xff, value & 0xff)
const u32be = (value) =>
  Uint8Array.of((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff)

const read_u16be = (bytes, offset) => (bytes[offset] << 8) | bytes[offset + 1]
const read_u32be = (bytes, offset) =>
  (((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0)

const as_bytes = (value) => {
  if (value instanceof Uint8Array) return value
  if (Array.isArray(value)) return Uint8Array.from(value)
  if (typeof value === 'string') return ENCODER.encode(value)
  return null
}

const utf16be = (text) => {
  const value = String(text ?? '')
  const out = new Uint8Array(value.length * 2 + 2)
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    out[index * 2] = (code >>> 8) & 0xff
    out[index * 2 + 1] = code & 0xff
  }
  return out
}

const decode_utf16be = (bytes) => {
  let end = bytes.length
  while (end >= 2 && bytes[end - 1] === 0 && bytes[end - 2] === 0) end -= 2
  let text = ''
  for (let index = 0; index < end; index += 2) {
    text += String.fromCharCode((bytes[index] << 8) | bytes[index + 1])
  }
  return text
}

const header_kind = (id) => {
  if (id <= 0x3f) return 'unicode'
  if (id <= 0x7f) return 'bytes'
  if (id <= 0xbf) return 'byte'
  return 'uint32'
}

const encode_header_body = (kind, value) => {
  if (kind === 'unicode') {
    const text = typeof value === 'string' ? utf16be(value) : as_bytes(value)
    return concat([u16be(text.length), text])
  }
  if (kind === 'bytes') {
    const bytes = as_bytes(value) ?? EMPTY
    return concat([u16be(bytes.length), bytes])
  }
  if (kind === 'byte') return Uint8Array.of(Number(value) & 0xff)
  return u32be(Number(value) >>> 0)
}

export const encode_header = ({ id, value }) => {
  const header_id = Number(id)
  const kind = header_kind(header_id)
  return concat([Uint8Array.of(header_id), encode_header_body(kind, value)])
}

const normalize_headers = (headers) => {
  if (Array.isArray(headers)) {
    return headers.map((entry) =>
      Array.isArray(entry) ? { id: entry[0], value: entry[1] } : entry)
  }
  if (headers instanceof Map) {
    return [...headers.entries()].map(([id, value]) => ({ id: Number(id), value }))
  }
  return []
}

const encode_connect_body = ({ version, flags, max_packet_size }) =>
  concat([
    Uint8Array.of(version & 0xff, flags & 0xff),
    u16be(max_packet_size & 0xffff),
  ])

const encode_setpath_body = ({ flags, constants }) =>
  Uint8Array.of(flags & 0xff, constants & 0xff)

const encode_base = ({ first, body = EMPTY, headers = [] }) => {
  const head = normalize_headers(headers).map((entry) => encode_header(entry))
  const payload = concat([body, ...head])
  return concat([Uint8Array.of(first), u16be(payload.length + 3), payload])
}

export const encode_request = ({
  opcode,
  final = true,
  version = OBEX_VERSION,
  flags = 0,
  max_packet_size = OBEX_DEFAULT_PACKET_SIZE,
  headers = [],
  body = EMPTY,
} = {}) => {
  const base = Number(opcode) & 0x7f
  const first = base | (final ? OBEX_FINAL : 0)
  if (base === OBEX_OP.CONNECT) {
    return encode_base({
      first, headers, body: concat([encode_connect_body({ version, flags, max_packet_size }), body]),
    })
  }
  if (base === OBEX_OP.SETPATH) {
    return encode_base({ first, headers, body: concat([encode_setpath_body({ flags, constants: 0 }), body]) })
  }
  return encode_base({ first, headers, body })
}

export const encode_response = ({
  code,
  version = OBEX_VERSION,
  flags = 0,
  max_packet_size = OBEX_DEFAULT_PACKET_SIZE,
  connect = false,
  headers = [],
} = {}) => {
  const value = Number(code) & 0xff
  if (connect) {
    return encode_base({
      first: value, headers, body: encode_connect_body({ version, flags, max_packet_size }),
    })
  }
  return encode_base({ first: value, headers })
}

const decode_header_at = (bytes, offset) => {
  if (offset >= bytes.length) return new Error('obex: truncated header')
  const id = bytes[offset]
  const kind = header_kind(id)
  const name = OBEX_HEADER_NAME[id] ?? `Header${id}`
  if (kind === 'byte') {
    return { id, name, value: bytes[offset + 1], next: offset + 2 }
  }
  if (kind === 'uint32') {
    if (offset + 5 > bytes.length) return new Error('obex: truncated uint32 header')
    return { id, name, value: read_u32be(bytes, offset + 1), next: offset + 5 }
  }
  if (offset + 3 > bytes.length) return new Error('obex: truncated header length')
  const length = read_u16be(bytes, offset + 1)
  const end = offset + 3 + length
  if (end > bytes.length) return new Error('obex: truncated header payload')
  const raw = bytes.slice(offset + 3, end)
  return {
    id,
    name,
    value: kind === 'unicode' ? decode_utf16be(raw) : raw,
    next: end,
  }
}

const decode_headers = (bytes, offset) => {
  const headers = new Map()
  const list = []
  let at = offset
  while (at < bytes.length) {
    const header = decode_header_at(bytes, at)
    if (header instanceof Error) return header
    headers.set(header.id, header.value)
    list.push(header)
    at = header.next
  }
  return { headers, list }
}

const REQUEST_OPCODES = Object.freeze(new Set([
  0x80, 0x81, 0x82, 0x02, 0x83, 0x03, 0x85, 0xff,
]))

const looks_like_connect_response = (bytes, first) =>
  first === 0xa0 && bytes.length >= 7 && bytes[3] === OBEX_VERSION

export const decode_packet = (bytes, options = {}) => {
  if (!(bytes instanceof Uint8Array)) return new Error('obex: expected a Uint8Array')
  if (bytes.length < 3) return new Error('obex: truncated packet')
  const total = read_u16be(bytes, 1)
  if (total < 3) return new Error('obex: invalid packet length')
  if (bytes.length < total) return new Error('obex: truncated packet')
  const data = bytes.slice(0, total)
  const first = data[0]
  const is_response = options.response === true || (options.request !== true && !REQUEST_OPCODES.has(first))
  if (is_response) {
    const connect = options.connect === true || (options.connect !== false && looks_like_connect_response(data, first))
    const extra = connect ? 4 : 0
    if (data.length < 3 + extra) return new Error('obex: truncated connect response')
    const parsed = decode_headers(data, 3 + extra)
    if (parsed instanceof Error) return parsed
    return {
      kind: 'response',
      code: first,
      name: OBEX_RESPONSE_NAME[first] ?? 'Unknown',
      final: first !== 0x90,
      consumed: total,
      version: connect ? data[3] : null,
      flags: connect ? data[4] : null,
      max_packet_size: connect ? read_u16be(data, 5) : null,
      headers: parsed.headers,
      header_list: parsed.list,
    }
  }
  const opcode = first & 0x7f
  const extra = opcode === OBEX_OP.CONNECT ? 4 : (opcode === OBEX_OP.SETPATH ? 2 : 0)
  if (data.length < 3 + extra) return new Error('obex: truncated request')
  const parsed = decode_headers(data, 3 + extra)
  if (parsed instanceof Error) return parsed
  if (opcode === OBEX_OP.CONNECT) {
    return {
      kind: 'request',
      opcode,
      final: (first & OBEX_FINAL) !== 0,
      consumed: total,
      version: data[3],
      flags: data[4],
      max_packet_size: read_u16be(data, 5),
      headers: parsed.headers,
      header_list: parsed.list,
    }
  }
  if (opcode === OBEX_OP.SETPATH) {
    return {
      kind: 'request',
      opcode,
      final: (first & OBEX_FINAL) !== 0,
      consumed: total,
      flags: data[3],
      constants: data[4],
      headers: parsed.headers,
      header_list: parsed.list,
    }
  }
  return {
    kind: 'request',
    opcode,
    final: (first & OBEX_FINAL) !== 0,
    consumed: total,
    headers: parsed.headers,
    header_list: parsed.list,
  }
}

export const header_value = (packet, id) =>
  packet?.headers?.get(Number(id)) ?? null

export const response_error = (code) => {
  const name = OBEX_RESPONSE_NAME[code] ?? 'Unknown'
  const detail = OBEX_RESPONSE_MESSAGES[code] ?? `response 0x${Number(code).toString(16)}`
  const error = new Error(`obex: ${detail}`)
  error.name = `Obex.${name}`
  error.code = code
  return error
}

export const is_success_response = (code) => code >= 0xa0 && code <= 0xaf

export { utf16be, decode_utf16be }
