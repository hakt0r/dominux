// mdns-wire — pure DNS message encoding/decoding for the mesh mDNS browser:
// names with compression pointers, PTR/SRV/TXT/A/AAAA records and the fixed
// multicast service constants.

export const MDNS_PORT = 5353
export const MDNS_ADDRESS = '224.0.0.251'
export const MESH_SERVICE_TYPE = '_dominux-mesh._tcp.local'
export const DEFAULT_TTL = 120
export const DNS_TYPE = Object.freeze({ A: 1, PTR: 12, TXT: 16, AAAA: 28, SRV: 33, ANY: 255 })
export const DNS_FLAGS = Object.freeze({ QUERY: 0, RESPONSE: 0x8400 })

export const CLASS_IN = 1
export const MAX_LABEL = 63
const HEADER_BYTES = 12
const MAX_JUMP = 32
const MAX_COUNT = 512
const encoder = new TextEncoder()
const decoder = new TextDecoder()

const fail = (errors, extra = {}) => ({ ok: false, errors: Array.isArray(errors) ? errors : [String(errors)], ...extra })
const u16be = (value) => Uint8Array.of((value >> 8) & 0xff, value & 0xff)
const u32be = (value) => Uint8Array.of(
  (value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff,
)
const read_u16 = (bytes, offset) => (bytes[offset] << 8) | bytes[offset + 1]
const read_u32 = (bytes, offset) =>
  ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0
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

export const ipv4_bytes = (text) => {
  const parts = String(text ?? '').split('.').map((part) => Number(part))
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null
  return Uint8Array.from(parts)
}

export const encode_name = (name) => {
  const text = String(name ?? '').replace(/\.$/, '')
  if (text === '') return Uint8Array.of(0)
  const parts = []
  for (const label of text.split('.')) {
    const bytes = encoder.encode(label)
    if (bytes.length === 0 || bytes.length > MAX_LABEL) {
      throw new Error(`dns: invalid label ${JSON.stringify(label)}`)
    }
    parts.push(Uint8Array.of(bytes.length), bytes)
  }
  parts.push(Uint8Array.of(0))
  return concat(parts)
}

export const decode_name = (bytes, offset = 0) => {
  const labels = []
  let at = offset
  let next = offset
  let jumps = 0
  let jumped = false
  for (;;) {
    if (at >= bytes.length) return null
    const length = bytes[at]
    if (length === 0) {
      if (!jumped) next = at + 1
      break
    }
    if ((length & 0xc0) === 0xc0) {
      if (at + 1 >= bytes.length) return null
      const pointer = ((length & 0x3f) << 8) | bytes[at + 1]
      if (pointer >= bytes.length) return null
      if (!jumped) next = at + 2
      jumped = true
      at = pointer
      jumps += 1
      if (jumps > MAX_JUMP) return null
      continue
    }
    if ((length & 0xc0) !== 0) return null
    const start = at + 1
    const end = start + length
    if (end > bytes.length) return null
    labels.push(decoder.decode(bytes.subarray(start, end)))
    at = end
  }
  return { name: labels.join('.'), next }
}

export const encode_txt_entries = (entries = []) => {
  const parts = []
  for (const entry of Array.isArray(entries) ? entries : []) {
    const text = typeof entry === 'string' ? entry : `${entry?.[0] ?? ''}=${entry?.[1] ?? ''}`
    const bytes = encoder.encode(text)
    if (bytes.length > 255) throw new Error('dns: TXT entry exceeds 255 bytes')
    parts.push(Uint8Array.of(bytes.length), bytes)
  }
  return concat(parts.length === 0 ? [Uint8Array.of(0)] : parts)
}

export const decode_txt_entries = (bytes) => {
  const entries = []
  let offset = 0
  while (offset < bytes.length) {
    const length = bytes[offset]
    const start = offset + 1
    if (start + length > bytes.length) return null
    entries.push(decoder.decode(bytes.subarray(start, start + length)))
    offset = start + length
  }
  return entries
}

const encode_rdata = (record) => {
  if (record.rawData instanceof Uint8Array) return record.rawData
  if (record.type === DNS_TYPE.PTR) return encode_name(record.target ?? record.data ?? '')
  if (record.type === DNS_TYPE.SRV) {
    return concat([
      u16be(record.priority ?? 0), u16be(record.weight ?? 0), u16be(record.port ?? 0),
      encode_name(record.target ?? ''),
    ])
  }
  if (record.type === DNS_TYPE.TXT) return encode_txt_entries(record.entries ?? record.data ?? [])
  if (record.type === DNS_TYPE.A) return ipv4_bytes(record.address) ?? new Uint8Array(4)
  if (record.type === DNS_TYPE.AAAA) return new Uint8Array(16)
  return record.rawData instanceof Uint8Array ? record.rawData : new Uint8Array(0)
}

export const encode_dns_message = (message = {}) => {
  const questions = Array.isArray(message.questions) ? message.questions : []
  const answers = Array.isArray(message.answers) ? message.answers : []
  const authorities = Array.isArray(message.authorities) ? message.authorities : []
  const additionals = Array.isArray(message.additionals) ? message.additionals : []
  const parts = []
  const header = new Uint8Array(HEADER_BYTES)
  const view = new DataView(header.buffer)
  view.setUint16(0, message.id ?? 0, false)
  view.setUint16(2, message.flags ?? DNS_FLAGS.QUERY, false)
  view.setUint16(4, questions.length, false)
  view.setUint16(6, answers.length, false)
  view.setUint16(8, authorities.length, false)
  view.setUint16(10, additionals.length, false)
  parts.push(header)
  for (const question of questions) {
    parts.push(encode_name(question.name), u16be(question.type ?? DNS_TYPE.PTR), u16be(question.class ?? CLASS_IN))
  }
  for (const record of [...answers, ...authorities, ...additionals]) {
    const rdata = encode_rdata(record)
    parts.push(
      encode_name(record.name),
      u16be(record.type),
      u16be(record.class ?? CLASS_IN),
      u32be(record.ttl ?? DEFAULT_TTL),
      u16be(rdata.length),
      rdata,
    )
  }
  return concat(parts)
}

const decode_record = (bytes, offset) => {
  const name = decode_name(bytes, offset)
  if (name === null || name.next + 10 > bytes.length) return null
  const type = read_u16(bytes, name.next)
  const klass = read_u16(bytes, name.next + 2)
  const ttl = read_u32(bytes, name.next + 4)
  const length = read_u16(bytes, name.next + 8)
  const start = name.next + 10
  const end = start + length
  if (end > bytes.length) return null
  const raw = bytes.subarray(start, end)
  const record = { name: name.name, type, class: klass, ttl, rawData: raw.slice() }
  if (type === DNS_TYPE.PTR) {
    const target = decode_name(bytes, start)
    if (target === null || target.next !== end) return null
    record.target = target.name
  } else if (type === DNS_TYPE.SRV) {
    if (length < 7) return null
    const target = decode_name(bytes, start + 6)
    if (target === null || target.next !== end) return null
    record.priority = read_u16(raw, 0)
    record.weight = read_u16(raw, 2)
    record.port = read_u16(raw, 4)
    record.target = target.name
  } else if (type === DNS_TYPE.TXT) {
    const entries = decode_txt_entries(raw)
    if (entries === null) return null
    record.entries = entries
  } else if (type === DNS_TYPE.A) {
    if (length !== 4) return null
    record.address = [...raw].join('.')
  } else if (type === DNS_TYPE.AAAA) {
    if (length !== 16) return null
    const groups = []
    for (let index = 0; index < 16; index += 2) groups.push(read_u16(raw, index).toString(16))
    record.address = groups.join(':')
  }
  return { record, next: end }
}

export const decode_dns_message = (input) => {
  if (!(input instanceof Uint8Array) || input.length < HEADER_BYTES) return fail(['dns: message is truncated'])
  const id = read_u16(input, 0)
  const flags = read_u16(input, 2)
  const counts = [read_u16(input, 4), read_u16(input, 6), read_u16(input, 8), read_u16(input, 10)]
  if (counts.some((count) => count > MAX_COUNT)) return fail(['dns: record count exceeds limit'])
  let offset = HEADER_BYTES
  const questions = []
  for (let index = 0; index < counts[0]; index++) {
    const name = decode_name(input, offset)
    if (name === null || name.next + 4 > input.length) return fail(['dns: malformed question'])
    questions.push({ name: name.name, type: read_u16(input, name.next), class: read_u16(input, name.next + 2) })
    offset = name.next + 4
  }
  const sections = []
  for (let section = 1; section <= 3; section++) {
    const records = []
    for (let index = 0; index < counts[section]; index++) {
      const decoded = decode_record(input, offset)
      if (decoded === null) return fail(['dns: malformed resource record'])
      records.push(decoded.record)
      offset = decoded.next
    }
    sections.push(records)
  }
  return {
    ok: true,
    message: {
      id, flags, questions,
      answers: sections[0], authorities: sections[1], additionals: sections[2],
    },
  }
}
