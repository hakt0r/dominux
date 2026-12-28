import { EMPTY } from '../bytes.js'
import { require_range } from '../validate.js'
export const MGMT_INDEX_NONE = 0xffff
export const HCI_DEV_NONE = MGMT_INDEX_NONE
export const MGMT_HDR_SIZE = 6
export const MGMT_MAX_PAYLOAD = 0xffff
export const MGMT_MAX_FRAME_SIZE = MGMT_HDR_SIZE + MGMT_MAX_PAYLOAD

const view_of = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const checked_u16 = (value, name) => require_range(value, 0, 0xffff, name, 'mgmt')
const as_payload = (payload) => {
  if (payload == null) return EMPTY
  if (payload instanceof Uint8Array) return payload
  if (Array.isArray(payload)) return Uint8Array.from(payload)
  throw new TypeError('mgmt: payload must be a Uint8Array')
}
export const encode_header = ({ opcode, index = MGMT_INDEX_NONE, length }) => {
  const bytes = new Uint8Array(MGMT_HDR_SIZE)
  const view = view_of(bytes)
  view.setUint16(0, checked_u16(opcode, 'opcode'), true)
  view.setUint16(2, checked_u16(index, 'index'), true)
  view.setUint16(4, checked_u16(length, 'length'), true)
  return bytes
}
export const decode_header = (bytes) => {
  if (!(bytes instanceof Uint8Array)) return new Error('mgmt: header must be a Uint8Array')
  if (bytes.length < MGMT_HDR_SIZE) return new Error('mgmt: truncated header')
  const view = view_of(bytes)
  return { opcode: view.getUint16(0, true), index: view.getUint16(2, true), length: view.getUint16(4, true) }
}
export const encode_frame = ({ opcode, index = MGMT_INDEX_NONE, payload = EMPTY }) => {
  const body = as_payload(payload)
  if (body.length > MGMT_MAX_PAYLOAD) throw new RangeError('mgmt: payload too large')
  const frame = new Uint8Array(MGMT_HDR_SIZE + body.length)
  frame.set(encode_header({ opcode, index, length: body.length }), 0)
  frame.set(body, MGMT_HDR_SIZE)
  return frame
}
export const decode_frame = (bytes) => {
  if (!(bytes instanceof Uint8Array)) return new Error('mgmt: frame must be a Uint8Array')
  const header = decode_header(bytes)
  if (header instanceof Error) return header
  const total = MGMT_HDR_SIZE + header.length
  if (bytes.length !== total) return new Error(`mgmt: frame length ${bytes.length}, expected ${total}`)
  return { opcode: header.opcode, index: header.index, payload: bytes.slice(MGMT_HDR_SIZE, total) }
}
export const create_accumulator = ({ max_payload = MGMT_MAX_PAYLOAD } = {}) => {
  let pending = EMPTY
  const take = () => {
    const frames = []
    const view = view_of(pending)
    let offset = 0
    while (pending.length - offset >= MGMT_HDR_SIZE) {
      const opcode = view.getUint16(offset, true)
      const index = view.getUint16(offset + 2, true)
      const length = view.getUint16(offset + 4, true)
      if (length > max_payload) {
        pending = EMPTY
        return new Error(`mgmt: payload ${length} exceeds ${max_payload}`)
      }
      const end = offset + MGMT_HDR_SIZE + length
      if (pending.length < end) break
      frames.push({ opcode, index, payload: pending.slice(offset + MGMT_HDR_SIZE, end) })
      offset = end
    }
    pending = offset === pending.length ? EMPTY : pending.slice(offset)
    return frames
  }
  const push = (chunk) => {
    if (!(chunk instanceof Uint8Array)) return new Error('mgmt: chunk must be a Uint8Array')
    if (chunk.length === 0) return []
    const merged = new Uint8Array(pending.length + chunk.length)
    merged.set(pending, 0)
    merged.set(chunk, pending.length)
    pending = merged
    return take()
  }
  return {
    push,
    reset: () => {
      pending = EMPTY
    },
    get pending() {
      return pending.length
    },
  }
}
