import { normalize_uuid } from '../profiles/sdp/uuid.js'
import {
  BNEP_CONTROL, BNEP_EXT_HEADER, BNEP_TYPE, BNEP_TYPE_MASK, BNEP_UUID,
} from './constants.js'

const EMPTY = new Uint8Array(0)
const the_error = (error) => error
const hex_digit = (char) => {
  const code = char.charCodeAt(0)
  if (code >= 48 && code <= 57) return code - 48
  if (code >= 97 && code <= 102) return code - 87
  if (code >= 65 && code <= 70) return code - 55
  return -1
}

const parse_hex = (hex) => {
  if (typeof hex !== 'string' || hex.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(hex)) {
    return new Error('bnep: invalid hex')
  }
  const out = new Uint8Array(hex.length / 2)
  for (let index = 0; index < out.length; index += 1) {
    out[index] = (hex_digit(hex[index * 2]) << 4) | hex_digit(hex[index * 2 + 1])
  }
  return out
}

export const parse_mac = (value) => {
  if (value instanceof Uint8Array && value.length === 6) return value.slice()
  if (Array.isArray(value) && value.length === 6) return Uint8Array.from(value)
  if (typeof value !== 'string') return new Error('bnep: invalid MAC address')
  const bytes = parse_hex(value.replace(/[:-]/g, ''))
  return bytes instanceof Error || bytes.length !== 6 ? new Error('bnep: invalid MAC address') : bytes
}

export const format_mac = (bytes) => {
  const value = parse_mac(bytes)
  return value instanceof Error ? '' : [...value].map((byte) => byte.toString(16).padStart(2, '0')).join(':')
}

const uuid_width = (normalized) => {
  if (normalized === null) return null
  const hex = normalized.replace(/-/g, '')
  if (hex.startsWith('0000') && hex.endsWith('00001000800000805f9b34fb')) return 2
  if (hex.endsWith('00001000800000805f9b34fb')) return 4
  return 16
}

const uuid_bytes_of = (value) => {
  if (value instanceof Uint8Array) return { size: value.length, bytes: value.slice() }
  const normalized = normalize_uuid(value ?? BNEP_UUID.PANU)
  if (normalized === null) return new Error('bnep: invalid UUID')
  const width = uuid_width(normalized)
  const hex = normalized.replace(/-/g, '')
  if (width === 16) return { size: 16, bytes: parse_hex(hex) }
  if (width === 4) return { size: 4, bytes: parse_hex(hex.slice(0, 8)) }
  return { size: 2, bytes: parse_hex(hex.slice(4, 8)) }
}

const uuid_of_bytes = (bytes, offset, size) => {
  if (size === 2) return normalize_uuid(((bytes[offset] << 8) | bytes[offset + 1]) & 0xffff)
  if (size === 4) {
    const value = ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0
    return normalize_uuid(value)
  }
  if (size === 16) {
    const hex = [...bytes.subarray(offset, offset + 16)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
    return normalize_uuid(hex)
  }
  return null
}

const u16be = (value) => Uint8Array.of((value >>> 8) & 0xff, value & 0xff)
const read_u16be = (bytes, offset) => (bytes[offset] << 8) | bytes[offset + 1]

export const encode_setup_conn_req = ({ destination_uuid = BNEP_UUID.NAP, source_uuid = BNEP_UUID.PANU } = {}) => {
  const destination = uuid_bytes_of(destination_uuid)
  const source = uuid_bytes_of(source_uuid)
  if (destination instanceof Error) return destination
  if (source instanceof Error) return source
  if (destination.size !== source.size) return new Error('bnep: UUID sizes differ')
  return Uint8Array.from([BNEP_TYPE.CONTROL, BNEP_CONTROL.SETUP_CONN_REQ, destination.size, ...destination.bytes, ...source.bytes])
}

export const encode_setup_conn_rsp = (code = 0) =>
  Uint8Array.from([BNEP_TYPE.CONTROL, BNEP_CONTROL.SETUP_CONN_RSP, (code >>> 8) & 0xff, code & 0xff])

export const encode_filter_rsp = (control = BNEP_CONTROL.FILTER_NET_TYPE_RSP, code = 0) =>
  Uint8Array.from([BNEP_TYPE.CONTROL, control, (code >>> 8) & 0xff, code & 0xff])

export const encode_filter_set = ({
  ranges = [],
  control = BNEP_CONTROL.FILTER_NET_TYPE_SET,
} = {}) => {
  const body = new Uint8Array(ranges.length * 4)
  for (const [index, range] of ranges.entries()) {
    body.set(u16be(range.start ?? range[0] ?? 0), index * 4)
    body.set(u16be(range.end ?? range[1] ?? 0), index * 4 + 2)
  }
  return Uint8Array.from([BNEP_TYPE.CONTROL, control, ...u16be(body.length), ...body])
}

export const encode_ethernet = ({
  destination,
  source,
  ether_type = 0x0800,
  payload = EMPTY,
  compressed = null,
} = {}) => {
  const dst = parse_mac(destination)
  const src = parse_mac(source)
  if (dst instanceof Error) return dst
  if (src instanceof Error) return src
  const data = payload instanceof Uint8Array ? payload : Uint8Array.from(payload ?? [])
  if (compressed === 'src') return Uint8Array.from([BNEP_TYPE.COMPRESSED_SRC_ONLY, ...src, ...u16be(ether_type), ...data])
  if (compressed === 'dst') return Uint8Array.from([BNEP_TYPE.COMPRESSED_DST_ONLY, ...dst, ...u16be(ether_type), ...data])
  if (compressed === 'both') return Uint8Array.from([BNEP_TYPE.COMPRESSED, ...u16be(ether_type), ...data])
  return Uint8Array.from([BNEP_TYPE.GENERAL, ...dst, ...src, ...u16be(ether_type), ...data])
}

const decode_control = (bytes) => {
  const control = bytes[1]
  if (control === BNEP_CONTROL.SETUP_CONN_REQ) {
    if (bytes.length < 3) return new Error('bnep: truncated setup request')
    const size = bytes[2]
    if (![2, 4, 16].includes(size) || bytes.length < 3 + size * 2) return new Error('bnep: invalid setup request')
    return {
      type: 'control',
      control,
      name: 'setup_connection_request',
      uuid_size: size,
      destination_uuid: uuid_of_bytes(bytes, 3, size),
      source_uuid: uuid_of_bytes(bytes, 3 + size, size),
    }
  }
  if (control === BNEP_CONTROL.SETUP_CONN_RSP || control === BNEP_CONTROL.FILTER_NET_TYPE_RSP ||
      control === BNEP_CONTROL.FILTER_MULTI_ADDR_RSP) {
    if (bytes.length < 4) return new Error('bnep: truncated control response')
    const code = read_u16be(bytes, 2)
    return { type: 'control', control, name: 'response', code }
  }
  if (control === BNEP_CONTROL.FILTER_NET_TYPE_SET) {
    if (bytes.length < 4) return new Error('bnep: truncated filter set')
    const length = read_u16be(bytes, 2)
    if (bytes.length < 4 + length || length % 4 !== 0) return new Error('bnep: invalid filter length')
    const ranges = []
    for (let offset = 4; offset < 4 + length; offset += 4) {
      ranges.push({ start: read_u16be(bytes, offset), end: read_u16be(bytes, offset + 2) })
    }
    return { type: 'control', control, name: 'filter_net_type_set', ranges }
  }
  if (control === BNEP_CONTROL.FILTER_MULTI_ADDR_SET) {
    if (bytes.length < 4) return new Error('bnep: truncated multicast filter')
    const length = read_u16be(bytes, 2)
    if (bytes.length < 4 + length || length % 12 !== 0) return new Error('bnep: invalid multicast filter')
    const pairs = []
    for (let offset = 4; offset < 4 + length; offset += 12) {
      pairs.push({
        start: format_mac(bytes.subarray(offset, offset + 6)),
        end: format_mac(bytes.subarray(offset + 6, offset + 12)),
      })
    }
    return { type: 'control', control, name: 'filter_multi_addr_set', pairs }
  }
  return { type: 'control', control, name: 'unknown' }
}

const decode_ethernet = (bytes, type) => {
  if (type === BNEP_TYPE.GENERAL) {
    if (bytes.length < 15) return new Error('bnep: truncated ethernet frame')
    return {
      type: 'ethernet',
      compressed: false,
      destination: format_mac(bytes.subarray(1, 7)),
      source: format_mac(bytes.subarray(7, 13)),
      ether_type: read_u16be(bytes, 13),
      payload: bytes.slice(15),
    }
  }
  if (type === BNEP_TYPE.COMPRESSED) {
    if (bytes.length < 3) return new Error('bnep: truncated compressed frame')
    return {
      type: 'ethernet', compressed: true, destination: null, source: null,
      ether_type: read_u16be(bytes, 1), payload: bytes.slice(3),
    }
  }
  if (bytes.length < 9) return new Error('bnep: truncated compressed frame')
  return {
    type: 'ethernet',
    compressed: true,
    destination: type === BNEP_TYPE.COMPRESSED_DST_ONLY ? format_mac(bytes.subarray(1, 7)) : null,
    source: type === BNEP_TYPE.COMPRESSED_SRC_ONLY ? format_mac(bytes.subarray(1, 7)) : null,
    ether_type: read_u16be(bytes, 7),
    payload: bytes.slice(9),
  }
}

const as_bytes = (value) => {
  if (value instanceof Uint8Array) return value
  if (Array.isArray(value)) return Uint8Array.from(value)
  return null
}

export const decode_bnep = (input) => {
  const bytes = input instanceof Uint8Array ? input : as_bytes(input)
  if (bytes === null || bytes.length === 0) return new Error('bnep: empty packet')
  const type = bytes[0] & BNEP_TYPE_MASK
  if (type === BNEP_TYPE.CONTROL) return decode_control(bytes)
  if (type === BNEP_TYPE.GENERAL || type === BNEP_TYPE.COMPRESSED ||
      type === BNEP_TYPE.COMPRESSED_SRC_ONLY || type === BNEP_TYPE.COMPRESSED_DST_ONLY) {
    return decode_ethernet(bytes, type)
  }
  return new Error(`bnep: unknown type ${type}`)
}

export const bnep_extended = (packet) => (packet.length > 0 ? (packet[0] & BNEP_EXT_HEADER) !== 0 : false)
