import { AVDTP_PACKET_TYPE, AVDTP_SIGNAL, AVDTP_SIGNAL_HEADER_BYTES } from './constants.js'

const EMPTY = new Uint8Array(0)
const MAX_SIGNAL_BYTES = 8192
const NO_MESSAGE = null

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

export const read_u16be = (bytes, offset) => ((bytes[offset] << 8) | bytes[offset + 1]) >>> 0

export const read_u32be = (bytes, offset) => (
  ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0
)

export const seid_byte = (seid) => (Number(seid) & 0x3f) << 2

export const seid_of = (byte) => (Number(byte) >> 2) & 0x3f

export const encode_sep_info = (sep) => Uint8Array.of(
  seid_byte(sep.seid) | (sep.in_use === true ? 0x02 : 0x00),
  ((Number(sep.media_type ?? 0) & 0x0f) << 4) | ((Number(sep.type ?? 0) & 0x03) << 2),
)

export const encode_seps = (seps) => concat_bytes(seps.map(encode_sep_info))

export const decode_sep_info = (bytes, offset = 0) => {
  if (bytes.length < offset + 2) return new Error('avdtp: truncated SEP info')
  const first = bytes[offset]
  const second = bytes[offset + 1]
  return {
    seid: seid_of(first),
    in_use: (first & 0x02) !== 0,
    media_type: (second >> 4) & 0x0f,
    type: (second >> 2) & 0x03,
  }
}

export const decode_seps = (payload) => {
  const bytes = as_bytes(payload)
  if (bytes === null) return new Error('avdtp: SEP list must be bytes')
  if (bytes.length % 2 !== 0) return new Error('avdtp: malformed SEP list length')
  const seps = []
  for (let offset = 0; offset < bytes.length; offset += 2) {
    const sep = decode_sep_info(bytes, offset)
    if (sep instanceof Error) return sep
    seps.push(sep)
  }
  return seps
}

export const encode_capabilities = (capabilities) => {
  const parts = []
  for (const capability of capabilities ?? []) {
    const data = as_bytes(capability?.data ?? EMPTY) ?? EMPTY
    if (data.length > 255) return new Error('avdtp: capability data is too long')
    parts.push(Uint8Array.of(Number(capability.category) & 0x3f, data.length), data)
  }
  return concat_bytes(parts)
}

export const decode_capabilities = (payload) => {
  const bytes = as_bytes(payload)
  if (bytes === null) return new Error('avdtp: capabilities must be bytes')
  const capabilities = []
  let offset = 0
  while (offset < bytes.length) {
    if (offset + 2 > bytes.length) return new Error('avdtp: truncated capability header')
    const category = bytes[offset] & 0x3f
    const length = bytes[offset + 1]
    offset += 2
    if (offset + length > bytes.length) return new Error('avdtp: truncated capability data')
    capabilities.push({ category, data: bytes.slice(offset, offset + length) })
    offset += length
  }
  return capabilities
}

export const find_capability = (capabilities, category) =>
  capabilities.find((entry) => entry.category === category) ?? null

export const encode_signal_header = ({ label = 0, packet_type = AVDTP_PACKET_TYPE.SINGLE, message_type = 0, signal, length }) =>
  concat_bytes([
    Uint8Array.of(((label & 0x0f) << 4) | ((packet_type & 0x03) << 2) | (message_type & 0x03)),
    Uint8Array.of(Number(signal) & 0xff),
    u16be(length),
  ])

export const encode_signal_packet = ({
  label = 0,
  packet_type = AVDTP_PACKET_TYPE.SINGLE,
  message_type = 0,
  signal,
  payload = EMPTY,
  length = payload.length,
}) => concat_bytes([encode_signal_header({ label, packet_type, message_type, signal, length }), payload])

export const encode_signal = ({ label = 0, message_type = 0, signal, payload = EMPTY }) =>
  encode_signal_packet({
    label,
    packet_type: AVDTP_PACKET_TYPE.SINGLE,
    message_type,
    signal,
    payload: as_bytes(payload) ?? EMPTY,
  })

export const encode_signal_fragments = ({
  label = 0,
  message_type = 0,
  signal,
  payload = EMPTY,
  max_bytes = 672,
}) => {
  const data = as_bytes(payload) ?? EMPTY
  const chunk_size = Math.max(1, Number(max_bytes) - AVDTP_SIGNAL_HEADER_BYTES)
  if (data.length <= chunk_size) {
    return [encode_signal_packet({
      label, packet_type: AVDTP_PACKET_TYPE.SINGLE, message_type, signal, payload: data,
    })]
  }
  const packets = []
  let offset = 0
  let first = true
  while (offset < data.length) {
    const end = Math.min(data.length, offset + chunk_size)
    const final = end >= data.length
    const packet_type = first
      ? AVDTP_PACKET_TYPE.START
      : (final ? AVDTP_PACKET_TYPE.END : AVDTP_PACKET_TYPE.CONTINUE)
    packets.push(encode_signal_packet({
      label,
      packet_type,
      message_type,
      signal,
      payload: data.subarray(offset, end),
      length: first ? data.length : end - offset,
    }))
    first = false
    offset = end
  }
  return packets
}

export const decode_signal_packet = (frame) => {
  const bytes = as_bytes(frame)
  if (bytes === null) return new Error('avdtp: packet must be bytes')
  if (bytes.length < AVDTP_SIGNAL_HEADER_BYTES) return new Error('avdtp: packet is too short')
  const header = bytes[0]
  const label = (header >> 4) & 0x0f
  const packet_type = (header >> 2) & 0x03
  const message_type = header & 0x03
  const signal = bytes[1]
  const length = read_u16be(bytes, 2)
  const payload = bytes.slice(AVDTP_SIGNAL_HEADER_BYTES)
  if (packet_type === AVDTP_PACKET_TYPE.SINGLE && payload.length !== length) {
    return new Error('avdtp: single packet length mismatch')
  }
  if (packet_type === AVDTP_PACKET_TYPE.START && payload.length > length) {
    return new Error('avdtp: start packet exceeds declared length')
  }
  if (packet_type !== AVDTP_PACKET_TYPE.SINGLE && packet_type !== AVDTP_PACKET_TYPE.START && payload.length !== length) {
    return new Error('avdtp: fragment length mismatch')
  }
  return { label, packet_type, message_type, signal, length, payload }
}

export const create_signal_reassembler = ({ max_bytes = MAX_SIGNAL_BYTES } = {}) => {
  let active = null

  const reset = () => {
    active = null
  }

  const finish = (packet, payload) => {
    const message = {
      label: packet.label,
      message_type: packet.message_type,
      signal: packet.signal,
      payload,
    }
    active = null
    return message
  }

  return (frame) => {
    const packet = decode_signal_packet(frame)
    if (packet instanceof Error) {
      reset()
      return packet
    }
    if (packet.packet_type === AVDTP_PACKET_TYPE.SINGLE) {
      if (active !== null) {
        reset()
        return new Error('avdtp: single packet interrupted a fragmented message')
      }
      return finish(packet, packet.payload)
    }
    if (packet.packet_type === AVDTP_PACKET_TYPE.START) {
      if (packet.length > max_bytes) {
        reset()
        return new Error('avdtp: fragmented message is too large')
      }
      active = {
        label: packet.label,
        message_type: packet.message_type,
        signal: packet.signal,
        expected: packet.length,
        chunks: [packet.payload],
        length: packet.payload.length,
      }
      if (active.length > active.expected) {
        reset()
        return new Error('avdtp: start packet exceeds declared length')
      }
      return NO_MESSAGE
    }
    if (active === null) return new Error('avdtp: fragment without a start packet')
    if (packet.label !== active.label || packet.signal !== active.signal ||
      packet.message_type !== active.message_type) {
      reset()
      return new Error('avdtp: fragment header mismatch')
    }
    active.chunks.push(packet.payload)
    active.length += packet.payload.length
    if (active.length > active.expected) {
      reset()
      return new Error('avdtp: fragmented message length overflow')
    }
    if (packet.packet_type === AVDTP_PACKET_TYPE.CONTINUE) return NO_MESSAGE
    if (active.length !== active.expected) {
      reset()
      return new Error('avdtp: fragmented message ended early')
    }
    return finish(packet, concat_bytes(active.chunks))
  }
}

export const list_signals = () => Object.keys(AVDTP_SIGNAL)
