// wire — versioned frame around a snapshot. No I/O: a transport only moves the
// bytes this module produces, so retrying the same snapshot is idempotent.

import { decode_base64, encode_base64 } from './base64.js'

export const WIRE_VERSION = 1
export const HEADER_BYTES = 16
export const MAGIC = Object.freeze([0x44, 0x4d, 0x49, 0x47])
export const FLAG_NONE = 0
const CHECKSUM_SEED = 0x811c9dc5
const CHECKSUM_PRIME = 0x01000193
const BYTES_MARKER = '__dmig_bytes'

const text_encoder = new TextEncoder()
const text_decoder = new TextDecoder()

const checksum = (bytes) => {
  let hash = CHECKSUM_SEED
  for (const byte of bytes) {
    hash ^= byte
    hash = Math.imul(hash, CHECKSUM_PRIME) >>> 0
  }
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
  view.setUint8(0, MAGIC[0])
  view.setUint8(1, MAGIC[1])
  view.setUint8(2, MAGIC[2])
  view.setUint8(3, MAGIC[3])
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
  const payload = text_encoder.encode(json)
  const bytes = new Uint8Array(HEADER_BYTES + payload.length)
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

const magic_ok = (magic) => magic.every((byte, index) => byte === MAGIC[index])

export const decode_snapshot = (bytes) => {
  if (!(bytes instanceof Uint8Array)) return fail('frame is not a Uint8Array')
  if (bytes.length < HEADER_BYTES) return fail('frame is shorter than its header')
  const header = header_of(bytes)
  if (!magic_ok(header.magic)) return fail('bad magic')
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
