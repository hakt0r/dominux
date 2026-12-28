import {
  decode_sbc_frame, decode_sbc, encode_sbc_frame, split_sbc_frames,
} from './sbc_codec.js'
import { frame_length, samples_per_frame, validate_sbc_config } from './sbc_config.js'

export const RTP_HEADER_SIZE = 12
export const RTP_VERSION = 2
export const RTP_PAYLOAD_TYPE_SBC = 96

const as_bytes = (value) => {
  if (value instanceof Uint8Array) return value
  if (Array.isArray(value)) return Uint8Array.from(value)
  return null
}

const u32be = (value) => Uint8Array.of(
  (value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff,
)

const read_u32be = (bytes, offset) => (
  ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0
)

const read_u16be = (bytes, offset) => ((bytes[offset] << 8) | bytes[offset + 1]) >>> 0

export const encode_rtp_header = ({
  version = RTP_VERSION,
  padding = false,
  extension = false,
  csrc_count = 0,
  marker = false,
  payload_type = RTP_PAYLOAD_TYPE_SBC,
  sequence = 0,
  timestamp = 0,
  ssrc = 0,
}) => Uint8Array.of(
  ((version & 0x03) << 6) | ((padding ? 1 : 0) << 5) | ((extension ? 1 : 0) << 4) | (csrc_count & 0x0f),
  ((marker ? 1 : 0) << 7) | (payload_type & 0x7f),
  (sequence >>> 8) & 0xff,
  sequence & 0xff,
  ...u32be(timestamp),
  ...u32be(ssrc),
)

export const parse_rtp_header = (bytes) => {
  const input = as_bytes(bytes)
  if (input === null) return new Error('rtp: packet must be bytes')
  if (input.length < RTP_HEADER_SIZE) return new Error('rtp: packet is too short')
  const version = (input[0] >> 6) & 0x03
  if (version !== RTP_VERSION) return new Error('rtp: unsupported version')
  if (((input[0] >> 4) & 0x01) !== 0) return new Error('rtp: extension header is not supported')
  const csrc_count = input[0] & 0x0f
  const offset = RTP_HEADER_SIZE + csrc_count * 4
  if (input.length < offset) return new Error('rtp: truncated CSRC list')
  return {
    header_bytes: offset,
    version,
    padding: (input[0] & 0x20) !== 0,
    extension: false,
    csrc_count,
    marker: (input[1] & 0x80) !== 0,
    payload_type: input[1] & 0x7f,
    sequence: read_u16be(input, 2),
    timestamp: read_u32be(input, 4),
    ssrc: read_u32be(input, 8),
  }
}

export const encode_rtp_packet = ({ header = {}, payload = new Uint8Array(0) }) => {
  const bytes = as_bytes(payload)
  if (bytes === null) return new Error('rtp: payload must be bytes')
  const prefix = encode_rtp_header(header)
  const out = new Uint8Array(prefix.length + bytes.length)
  out.set(prefix, 0)
  out.set(bytes, prefix.length)
  return out
}

export const decode_rtp_packet = (packet) => {
  const bytes = as_bytes(packet)
  const header = parse_rtp_header(bytes)
  if (header instanceof Error) return header
  let end = bytes.length
  if (header.padding && end > header.header_bytes) end -= bytes[end - 1]
  if (end < header.header_bytes) return new Error('rtp: invalid padding')
  return { header, payload: bytes.slice(header.header_bytes, end) }
}

export const create_rtp_sbc_stream = ({
  config,
  payload_type = RTP_PAYLOAD_TYPE_SBC,
  ssrc = 1,
  sequence = 0,
  timestamp = 0,
  marker = true,
} = {}) => {
  const invalid = validate_sbc_config(config)
  if (invalid instanceof Error) return invalid
  let next_sequence = sequence & 0xffff
  let next_timestamp = timestamp >>> 0
  let next_marker = marker === true
  const samples = samples_per_frame(config)
  const frame_bytes = frame_length(config)

  const packetize = (pcm) => {
    const bytes = as_bytes(pcm)
    if (bytes === null) return new Error('rtp: PCM must be bytes')
    const frame_pcm = samples * (config.channel_mode === 'mono' ? 1 : 2) * 2
    const packets = []
    for (let offset = 0; offset + frame_pcm <= bytes.length; offset += frame_pcm) {
      const encoded = encode_sbc_frame(bytes.subarray(offset, offset + frame_pcm), config)
      if (encoded instanceof Error) return encoded
      const header = {
        marker: next_marker,
        payload_type,
        sequence: next_sequence,
        timestamp: next_timestamp,
        ssrc: ssrc >>> 0,
      }
      const packet = encode_rtp_packet({ header, payload: encoded })
      if (packet instanceof Error) return packet
      packets.push(packet)
      next_sequence = (next_sequence + 1) & 0xffff
      next_timestamp = (next_timestamp + samples) >>> 0
      next_marker = false
    }
    return packets
  }

  const depacketize = (packet) => {
    const parsed = decode_rtp_packet(packet)
    if (parsed instanceof Error) return parsed
    if (parsed.header.payload_type !== payload_type) return new Error('rtp: unexpected payload type')
    const frames = split_sbc_frames(parsed.payload)
    if (frames instanceof Error) return frames
    const pcm_parts = []
    for (const entry of frames) {
      if (entry.length !== frame_bytes) return new Error('rtp: SBC frame length changed mid-stream')
      const decoded = decode_sbc_frame(entry.frame)
      if (decoded instanceof Error) return decoded
      pcm_parts.push(decoded.pcm)
    }
    const total = pcm_parts.reduce((sum, part) => sum + part.length, 0)
    const pcm = new Uint8Array(total)
    let at = 0
    for (const part of pcm_parts) {
      pcm.set(part, at)
      at += part.length
    }
    return {
      header: parsed.header,
      pcm,
      frames: frames.length,
      samples: samples_per_frame(config) * frames.length,
    }
  }

  const decode_payload = (payload) => {
    const bytes = as_bytes(payload)
    if (bytes === null) return new Error('rtp: payload must be bytes')
    return decode_sbc(bytes)
  }

  return {
    config,
    payload_type,
    ssrc: ssrc >>> 0,
    samples_per_frame: samples,
    frame_bytes,
    packetize,
    depacketize,
    decode_payload,
    set_marker: (value = true) => {
      next_marker = value === true
    },
    state: () => ({ sequence: next_sequence, timestamp: next_timestamp, marker: next_marker }),
  }
}

export const create_rtp_packetizer = create_rtp_sbc_stream
