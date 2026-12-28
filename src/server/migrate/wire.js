const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const VALUES = new Map([...ALPHABET].map((character, index) => [character, index]))
const symbol = (bytes, index, slot) => {
  const value = ((bytes[index] ?? 0) << 16) | ((bytes[index + 1] ?? 0) << 8) | (bytes[index + 2] ?? 0)
  return ALPHABET[(value >>> (18 - slot * 6)) & 0x3f]
}
const encode_base64 = (bytes) => {
  const output = []
  for (let index = 0; index < bytes.length; index += 3) {
    const remaining = bytes.length - index
    output.push(symbol(bytes, index, 0), symbol(bytes, index, 1))
    output.push(remaining > 1 ? symbol(bytes, index, 2) : '=')
    output.push(remaining > 2 ? symbol(bytes, index, 3) : '=')
  }
  return output.join('')
}
const invalid = (text) => text.replace(/=+$/, '').split('').some((character) => !VALUES.has(character))
const sextet = (text, index) => (text[index] === '=' ? 0 : VALUES.get(text[index]))
const decode_base64 = (text) => {
  if (typeof text !== 'string' || text.length % 4 !== 0) return new Error('base64: length is not a multiple of four')
  if (invalid(text)) return new Error('base64: invalid character')
  if (text.endsWith('===')) return new Error('base64: invalid padding')
  const padded = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0
  const bytes = new Uint8Array((text.length / 4) * 3 - padded)
  let offset = 0
  for (let index = 0; index < text.length; index += 4) {
    const value = (sextet(text, index) << 18) | (sextet(text, index + 1) << 12) |
      (sextet(text, index + 2) << 6) | sextet(text, index + 3)
    if (offset < bytes.length) bytes[offset++] = (value >>> 16) & 0xff
    if (offset < bytes.length) bytes[offset++] = (value >>> 8) & 0xff
    if (offset < bytes.length) bytes[offset++] = value & 0xff
  }
  return bytes
}
export const WIRE_VERSION = 1, HEADER_BYTES = 16
const MAGIC = Object.freeze([0x44, 0x4d, 0x49, 0x47]), FLAG_NONE = 0, CHECKSUM_SEED = 0x811c9dc5
const CHECKSUM_PRIME = 0x01000193, BYTES_MARKER = '__dmig_bytes', text_encoder = new TextEncoder()
const text_decoder = new TextDecoder()
const checksum = (bytes) => {
  let hash = CHECKSUM_SEED
  for (const byte of bytes) hash = Math.imul(hash ^ byte, CHECKSUM_PRIME) >>> 0
  return hash >>> 0
}
const to_wire = (value) => {
  if (value instanceof Uint8Array) return { [BYTES_MARKER]: encode_base64(value) }
  if (Array.isArray(value)) return value.map(to_wire)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, to_wire(item)]))
}
const from_wire = (value) => {
  if (Array.isArray(value)) return value.map(from_wire)
  if (value === null || typeof value !== 'object') return value
  const keys = Object.keys(value)
  if (keys.length === 1 && typeof value[BYTES_MARKER] === 'string') return decode_base64(value[BYTES_MARKER])
  return Object.fromEntries(keys.map((key) => [key, from_wire(value[key])]))
}
const write_header = (view, payload, flags) => {
  for (let index = 0; index < MAGIC.length; index++) view.setUint8(index, MAGIC[index])
  view.setUint16(4, WIRE_VERSION, true)
  view.setUint16(6, flags, true)
  view.setUint32(8, payload.length, true)
  view.setUint32(12, checksum(payload), true)
}
export const encode_snapshot = (snapshot, flags = FLAG_NONE) => {
  let json = null
  try {
    json = JSON.stringify(to_wire(snapshot))
  } catch (error) {
    return new Error(`wire: snapshot is not serializable: ${error.message}`)
  }
  const payload = text_encoder.encode(json), bytes = new Uint8Array(HEADER_BYTES + payload.length)
  write_header(new DataView(bytes.buffer), payload, flags)
  bytes.set(payload, HEADER_BYTES)
  return bytes
}
const fail = (message) => ({ ok: false, snapshot: null, error: new Error(`wire: ${message}`) })
const header_of = (bytes) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return {
    magic: [view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3)],
    version: view.getUint16(4, true),
    flags: view.getUint16(6, true),
    length: view.getUint32(8, true),
    checksum: view.getUint32(12, true),
  }
}
export const decode_snapshot = (bytes) => {
  if (!(bytes instanceof Uint8Array)) return fail('frame is not a Uint8Array')
  if (bytes.length < HEADER_BYTES) return fail('frame is shorter than its header')
  const header = header_of(bytes)
  if (!header.magic.every((byte, index) => byte === MAGIC[index])) return fail('bad magic')
  if (header.version !== WIRE_VERSION) return fail(`unsupported version ${header.version}`)
  if (bytes.length !== HEADER_BYTES + header.length) return fail('payload length does not match the frame')
  const payload = bytes.subarray(HEADER_BYTES)
  if (checksum(payload) !== header.checksum) return fail('checksum mismatch')
  let parsed = null
  try {
    parsed = JSON.parse(text_decoder.decode(payload))
  } catch (error) {
    return fail(`payload is not UTF-8 JSON: ${error.message}`)
  }
  const snapshot = from_wire(parsed)
  if (snapshot?.format !== 'dominux-seat' || snapshot?.version !== 1) return fail('unknown snapshot format')
  return { ok: true, snapshot, flags: header.flags, error: null }
}
