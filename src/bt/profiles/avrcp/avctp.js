import { AVCTP_CTYPE, AVCTP_HEADER_BYTES, AVCTP_PACKET_TYPE, AVCTP_PID_AVRCP } from './constants.js'

const EMPTY = new Uint8Array(0)
const MAX_FRAME_BYTES = 65535

export const concat_bytes = (parts) => {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

export const as_bytes = (value) => {
  if (value instanceof Uint8Array) return value
  if (Array.isArray(value)) return Uint8Array.from(value)
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  return null
}

export const u16be = (value) => Uint8Array.of((value >>> 8) & 0xff, value & 0xff)
export const u32be = (value) => Uint8Array.of(
  (value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff,
)
export const read_u16be = (bytes, offset) => ((bytes[offset] << 8) | bytes[offset + 1]) >>> 0
export const read_u32be = (bytes, offset) => (
  ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0
)

export const encode_avctp = ({
  transaction = 0,
  packet_type = AVCTP_PACKET_TYPE.SINGLE,
  ctype = AVCTP_CTYPE.COMMAND,
  pid = AVCTP_PID_AVRCP,
  payload = EMPTY,
}) => {
  const body = as_bytes(payload) ?? EMPTY
  const header = Uint8Array.of(
    ((transaction & 0x0f) << 4) | ((packet_type & 0x03) << 2) | (ctype & 0x03),
    ...u16be(pid),
  )
  return concat_bytes([header, body])
}

export const decode_avctp = (frame) => {
  const bytes = as_bytes(frame)
  if (bytes === null) return new Error('avctp: frame must be bytes')
  if (bytes.length < AVCTP_HEADER_BYTES) return new Error('avctp: frame is too short')
  const first = bytes[0]
  return {
    transaction: (first >> 4) & 0x0f,
    packet_type: (first >> 2) & 0x03,
    ctype: first & 0x03,
    pid: read_u16be(bytes, 1),
    payload: bytes.slice(AVCTP_HEADER_BYTES),
  }
}

export const encode_avctp_fragments = ({
  transaction = 0,
  ctype = AVCTP_CTYPE.COMMAND,
  pid = AVCTP_PID_AVRCP,
  payload = EMPTY,
  max_bytes = 512,
}) => {
  const body = as_bytes(payload) ?? EMPTY
  const chunk_size = Math.max(1, Number(max_bytes) - AVCTP_HEADER_BYTES)
  if (body.length <= chunk_size) {
    return [encode_avctp({ transaction, ctype, pid, payload: body })]
  }
  const packets = []
  let offset = 0
  let first = true
  while (offset < body.length) {
    const end = Math.min(body.length, offset + chunk_size)
    const final = end >= body.length
    const packet_type = first
      ? AVCTP_PACKET_TYPE.START
      : (final ? AVCTP_PACKET_TYPE.END : AVCTP_PACKET_TYPE.CONTINUE)
    packets.push(encode_avctp({ transaction, packet_type, ctype, pid, payload: body.subarray(offset, end) }))
    first = false
    offset = end
  }
  return packets
}

export const create_avctp_reassembler = ({ max_bytes = MAX_FRAME_BYTES } = {}) => {
  let active = null
  const reset = () => {
    active = null
  }
  return (frame) => {
    const packet = decode_avctp(frame)
    if (packet instanceof Error) {
      reset()
      return packet
    }
    if (packet.packet_type === AVCTP_PACKET_TYPE.SINGLE) {
      if (active !== null) {
        reset()
        return new Error('avctp: single packet interrupted a fragmented message')
      }
      return packet
    }
    if (packet.packet_type === AVCTP_PACKET_TYPE.START) {
      active = {
        transaction: packet.transaction,
        ctype: packet.ctype,
        pid: packet.pid,
        chunks: [packet.payload],
        length: packet.payload.length,
      }
      if (active.length > max_bytes) {
        reset()
        return new Error('avctp: fragmented message is too large')
      }
      return null
    }
    if (active === null) return new Error('avctp: fragment without start')
    if (packet.transaction !== active.transaction || packet.ctype !== active.ctype || packet.pid !== active.pid) {
      reset()
      return new Error('avctp: fragment header mismatch')
    }
    active.chunks.push(packet.payload)
    active.length += packet.payload.length
    if (active.length > max_bytes) {
      reset()
      return new Error('avctp: fragmented message is too large')
    }
    if (packet.packet_type === AVCTP_PACKET_TYPE.CONTINUE) return null
    const complete = {
      transaction: active.transaction,
      ctype: active.ctype,
      pid: active.pid,
      packet_type: AVCTP_PACKET_TYPE.SINGLE,
      payload: concat_bytes(active.chunks),
    }
    active = null
    return complete
  }
}
