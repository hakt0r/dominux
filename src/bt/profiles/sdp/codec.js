import {
  SDP_DATA_TYPE, SDP_SIZE_INDEX,
} from './constants.js'
import {
  decode_uuid_bytes, has_bluetooth_base_prefix, hex_to_bytes, uuid_hex, uuid_width,
} from './uuid.js'

export {
  bytes_to_hex, hex_to_bytes, normalize_uuid, uuid16, uuid32, uuid_number, uuid_width,
} from './uuid.js'

const ENCODER = new TextEncoder()
const DECODER = new TextDecoder()
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER)
const FIXED_SIZES = Object.freeze([1, 2, 4, 8, 16])
const UUID_WIDTHS = Object.freeze({ 2: SDP_SIZE_INDEX.TWO, 4: SDP_SIZE_INDEX.FOUR, 16: SDP_SIZE_INDEX.SIXTEEN })

const to_bigint = (value) => (typeof value === 'bigint' ? value : BigInt(Math.trunc(Number(value) || 0)))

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

const to_bytes = (value) => {
  if (value instanceof Uint8Array) return value
  if (Array.isArray(value)) return Uint8Array.from(value)
  if (typeof value === 'string') return ENCODER.encode(value)
  return null
}

export const decode_text = (value) => {
  if (typeof value === 'string') return value
  if (value instanceof Uint8Array) return DECODER.decode(value).replace(/\0+$/, '')
  return ''
}

const is_spec = (value) => value !== null && typeof value === 'object' && typeof value.type === 'number'

export const sdp_nil = () => ({ type: SDP_DATA_TYPE.NIL, value: null })
export const sdp_uint = (value, size = null) => ({ type: SDP_DATA_TYPE.UINT, value, size })
export const sdp_int = (value, size = null) => ({ type: SDP_DATA_TYPE.INT, value, size })
export const sdp_uuid = (value, size = null) => ({ type: SDP_DATA_TYPE.UUID, value, size })
export const sdp_text = (value, size = null) => ({ type: SDP_DATA_TYPE.TEXT, value, size })
export const sdp_bool = (value) => ({ type: SDP_DATA_TYPE.BOOL, value: value === true })
export const sdp_sequence = (value) => ({ type: SDP_DATA_TYPE.SEQUENCE, value: Array.isArray(value) ? value : [value] })
export const sdp_alternative = (value) => ({ type: SDP_DATA_TYPE.ALTERNATIVE, value: Array.isArray(value) ? value : [value] })
export const sdp_url = (value, size = null) => ({ type: SDP_DATA_TYPE.URL, value, size })

const as_spec = (value) => {
  if (is_spec(value)) return value
  if (value instanceof Uint8Array) return sdp_text(value)
  if (typeof value === 'string') return sdp_text(value)
  if (typeof value === 'number' || typeof value === 'bigint') return sdp_uint(value)
  if (typeof value === 'boolean') return sdp_bool(value)
  if (Array.isArray(value)) return sdp_sequence(value)
  if (value === null || value === undefined) return sdp_nil()
  throw new TypeError('sdp: cannot encode value')
}

const encode_big_endian = (value, width, signed = false) => {
  const big = to_bigint(value)
  const bits = BigInt(width * 8)
  const min = signed ? -(1n << (bits - 1n)) : 0n
  const max = signed ? (1n << (bits - 1n)) - 1n : (1n << bits) - 1n
  if (big < min || big > max) throw new RangeError('sdp: integer out of range')
  let remaining = big < 0n ? (1n << bits) + big : big
  const out = new Uint8Array(width)
  for (let index = width - 1; index >= 0; index -= 1) {
    out[index] = Number(remaining & 0xffn)
    remaining >>= 8n
  }
  return { bytes: out, shifted: remaining }
}

const encode_uint = (spec) => {
  const big = to_bigint(spec.value)
  const signed = spec.type === SDP_DATA_TYPE.INT
  let width = spec.size
  if (width === null || width === undefined) {
    width = 16
    if (signed) {
      if (big >= -0x80n && big <= 0x7fn) width = 1
      else if (big >= -0x8000n && big <= 0x7fffn) width = 2
      else if (big >= -0x80000000n && big <= 0x7fffffffn) width = 4
      else if (big >= -0x8000000000000000n && big <= 0x7fffffffffffffffn) width = 8
    } else if (big <= 0xffn) width = 1
    else if (big <= 0xffffn) width = 2
    else if (big <= 0xffffffffn) width = 4
    else if (big <= 0xffffffffffffffffn) width = 8
  }
  if (!FIXED_SIZES.includes(width) || width === 16) throw new RangeError('sdp: invalid integer width')
  const index = FIXED_SIZES.indexOf(width)
  const encoded = encode_big_endian(spec.value, width, signed)
  return concat([Uint8Array.of((spec.type << 3) | index), encoded.bytes])
}

const encode_uuid = (spec) => {
  let width = spec.size
  if (width === null || width === undefined) width = uuid_width(spec.value)
  if (width === null || UUID_WIDTHS[width] === undefined) throw new RangeError('sdp: invalid UUID')
  const hex = uuid_hex(spec.value)
  if (hex === null) throw new RangeError('sdp: invalid UUID')
  let bytes
  if (width === 2) {
    if (!has_bluetooth_base_prefix(hex) || !hex.startsWith('0000')) throw new RangeError('sdp: not a 16-bit Bluetooth UUID')
    const value = Number.parseInt(hex.slice(4, 8), 16)
    bytes = Uint8Array.of((value >> 8) & 0xff, value & 0xff)
  } else if (width === 4) {
    if (!has_bluetooth_base_prefix(hex)) throw new RangeError('sdp: not a 32-bit Bluetooth UUID')
    const value = Number.parseInt(hex.slice(0, 8), 16) >>> 0
    bytes = Uint8Array.of((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff)
  } else {
    bytes = hex_to_bytes(hex)
    if (bytes instanceof Error) throw bytes
  }
  return concat([Uint8Array.of((spec.type << 3) | UUID_WIDTHS[width]), bytes])
}

const encode_header = (type, length) => {
  if (length <= 0xff) return Uint8Array.of((type << 3) | SDP_SIZE_INDEX.VAR8, length)
  if (length <= 0xffff) {
    return Uint8Array.of((type << 3) | SDP_SIZE_INDEX.VAR16, (length >>> 8) & 0xff, length & 0xff)
  }
  return Uint8Array.of(
    (type << 3) | SDP_SIZE_INDEX.VAR32,
    (length >>> 24) & 0xff, (length >>> 16) & 0xff, (length >>> 8) & 0xff, length & 0xff,
  )
}

const encode_text_like = (type, value, size) => {
  const bytes = to_bytes(value)
  if (bytes === null) throw new TypeError('sdp: text must be a string or bytes')
  if (size !== null && size !== undefined) {
    const index = FIXED_SIZES.indexOf(size)
    if (index < 0 || bytes.length !== size) throw new RangeError('sdp: fixed text size mismatch')
    return concat([Uint8Array.of((type << 3) | index), bytes])
  }
  return concat([encode_header(type, bytes.length), bytes])
}

export const encode_element = (value) => {
  const spec = as_spec(value)
  if (spec.type === SDP_DATA_TYPE.NIL) return Uint8Array.of(0)
  if (spec.type === SDP_DATA_TYPE.UINT || spec.type === SDP_DATA_TYPE.INT) return encode_uint(spec)
  if (spec.type === SDP_DATA_TYPE.UUID) return encode_uuid(spec)
  if (spec.type === SDP_DATA_TYPE.TEXT || spec.type === SDP_DATA_TYPE.URL) {
    return encode_text_like(spec.type, spec.value, spec.size)
  }
  if (spec.type === SDP_DATA_TYPE.BOOL) return Uint8Array.of((SDP_DATA_TYPE.BOOL << 3) | SDP_SIZE_INDEX.ONE, spec.value ? 1 : 0)
  if (spec.type === SDP_DATA_TYPE.SEQUENCE || spec.type === SDP_DATA_TYPE.ALTERNATIVE) {
    const items = Array.isArray(spec.value) ? spec.value : [spec.value]
    const payload = concat(items.map((item) => encode_element(item)))
    return concat([encode_header(spec.type, payload.length), payload])
  }
  throw new RangeError('sdp: unknown data element type')
}

export const parse_element_header = (bytes, offset = 0) => {
  if (!(bytes instanceof Uint8Array)) return new Error('sdp: expected a Uint8Array')
  if (!Number.isInteger(offset) || offset < 0 || offset >= bytes.length) return new Error('sdp: truncated element')
  const descriptor = bytes[offset]
  const type = descriptor >>> 3
  const index = descriptor & 7
  if (type > SDP_DATA_TYPE.URL) return new Error('sdp: unknown element type')
  let header = 1
  let size = 0
  if (type === SDP_DATA_TYPE.NIL) {
    if (index !== 0) return new Error('sdp: invalid NIL element')
  } else if (index <= SDP_SIZE_INDEX.SIXTEEN) {
    size = FIXED_SIZES[index]
  } else {
    const width = index === SDP_SIZE_INDEX.VAR8 ? 1 : (index === SDP_SIZE_INDEX.VAR16 ? 2 : 4)
    if (offset + 1 + width > bytes.length) return new Error('sdp: truncated length')
    for (let step = 0; step < width; step += 1) size = (size * 256) + bytes[offset + 1 + step]
    header += width
  }
  if (offset + header + size > bytes.length) return new Error('sdp: truncated element payload')
  return {
    type,
    index,
    header,
    size,
    data_start: offset + header,
    next: offset + header + size,
  }
}

const decode_uint_value = (payload, signed) => {
  let big = 0n
  for (const byte of payload) big = (big << 8n) | BigInt(byte)
  if (signed && payload.length > 0 && (payload[0] & 0x80) !== 0) big -= 1n << BigInt(payload.length * 8)
  if (big <= MAX_SAFE && big >= -MAX_SAFE) return Number(big)
  return big
}

export const decode_data_element = (bytes, offset = 0) => decode_element(bytes, offset)
export const encode_data_element = (value) => encode_element(value)

export const decode_element = (bytes, offset = 0) => {
  const header = parse_element_header(bytes, offset)
  if (header instanceof Error) return header
  const payload = bytes.subarray(header.data_start, header.next)
  const base = { type: header.type, offset, header: header.header, length: header.size, next: header.next, raw: bytes.slice(offset, header.next) }
  if (header.type === SDP_DATA_TYPE.NIL) return { ...base, value: null }
  if (header.type === SDP_DATA_TYPE.UINT || header.type === SDP_DATA_TYPE.INT) {
    return { ...base, value: decode_uint_value(payload, header.type === SDP_DATA_TYPE.INT) }
  }
  if (header.type === SDP_DATA_TYPE.UUID) {
    const value = decode_uuid_bytes(payload)
    return value === null ? new Error(`sdp: invalid UUID size ${payload.length}`) : { ...base, value }
  }
  if (header.type === SDP_DATA_TYPE.TEXT || header.type === SDP_DATA_TYPE.URL) {
    return { ...base, value: payload.slice() }
  }
  if (header.type === SDP_DATA_TYPE.BOOL) {
    if (payload.length !== 1) return new Error('sdp: invalid BOOLEAN size')
    return { ...base, value: payload[0] !== 0 }
  }
  const elements = []
  let position = 0
  while (position < payload.length) {
    const child = decode_element(payload, position)
    if (child instanceof Error) return child
    elements.push(child)
    position = child.next
  }
  return { ...base, value: elements.map((element) => element.value), elements }
}

export const decode_elements = (bytes) => {
  if (!(bytes instanceof Uint8Array)) return new Error('sdp: expected a Uint8Array')
  const elements = []
  let offset = 0
  while (offset < bytes.length) {
    const element = decode_element(bytes, offset)
    if (element instanceof Error) return element
    elements.push(element)
    offset = element.next
  }
  return elements
}

const u16be = (value) => Uint8Array.of((value >>> 8) & 0xff, value & 0xff)
const read_u16be = (bytes, offset) => (bytes[offset] << 8) | bytes[offset + 1]

const attribute_content = (bytes) => {
  if (bytes.length === 0) return { content: bytes, error: null }
  const type = bytes[0] >>> 3
  if (type !== SDP_DATA_TYPE.SEQUENCE) return { content: bytes, error: null }
  const header = parse_element_header(bytes, 0)
  if (header instanceof Error) return { content: null, error: header }
  if (header.next !== bytes.length) return { content: null, error: new Error('sdp: trailing bytes after attribute list') }
  return { content: bytes.subarray(header.data_start, header.next), error: null }
}

export const decode_attribute_list = (bytes) => {
  if (!(bytes instanceof Uint8Array)) return new Error('sdp: expected a Uint8Array')
  const { content, error } = attribute_content(bytes)
  if (error instanceof Error) return error
  const attributes = new Map()
  let offset = 0
  while (offset < content.length) {
    if (offset + 2 > content.length) return new Error('sdp: truncated attribute id')
    const id = read_u16be(content, offset)
    const element = decode_element(content, offset + 2)
    if (element instanceof Error) return element
    attributes.set(id, element.value)
    offset = element.next
  }
  return attributes
}

export const decode_attribute_lists = (bytes) => {
  if (!(bytes instanceof Uint8Array)) return new Error('sdp: expected a Uint8Array')
  if (bytes.length === 0) return []
  const outer = parse_element_header(bytes, 0)
  if (outer instanceof Error) return outer
  if (outer.type !== SDP_DATA_TYPE.SEQUENCE) return new Error('sdp: attribute lists are not a sequence')
  if (outer.next !== bytes.length) return new Error('sdp: trailing bytes after attribute lists')
  const lists = []
  let offset = outer.data_start
  while (offset < outer.next) {
    const inner = parse_element_header(bytes, offset)
    if (inner instanceof Error) return inner
    if (inner.type !== SDP_DATA_TYPE.SEQUENCE) return new Error('sdp: attribute list entry is not a sequence')
    const decoded = decode_attribute_list(bytes.slice(offset, inner.next))
    if (decoded instanceof Error) return decoded
    lists.push(decoded)
    offset = inner.next
  }
  return lists
}

const encode_attributes_body = (entries) => {
  const parts = []
  for (const [id, value] of entries) {
    if (!Number.isInteger(id) || id < 0 || id > 0xffff) throw new RangeError('sdp: attribute id out of range')
    parts.push(u16be(id), encode_element(value))
  }
  return concat(parts)
}

const normalize_entries = (attributes) => {
  if (attributes instanceof Map) return [...attributes.entries()]
  if (Array.isArray(attributes)) return attributes
  throw new TypeError('sdp: attributes must be a Map or an entry list')
}

export const encode_attribute_list = (attributes) => {
  const body = encode_attributes_body(normalize_entries(attributes))
  return concat([encode_header(SDP_DATA_TYPE.SEQUENCE, body.length), body])
}

export const encode_attribute_lists = (lists) => {
  if (!Array.isArray(lists)) throw new TypeError('sdp: attribute lists must be an array')
  const body = concat(lists.map((list) => encode_attribute_list(list)))
  return concat([encode_header(SDP_DATA_TYPE.SEQUENCE, body.length), body])
}

export const encode_attribute_id_list = (ids) => {
  const items = []
  for (const entry of ids ?? []) {
    if (typeof entry === 'object' && entry !== null && 'start' in entry && 'end' in entry) {
      const value = ((entry.start & 0xffff) << 16) | (entry.end & 0xffff)
      items.push(sdp_uint(value, 4))
    } else {
      items.push(sdp_uint(Number(entry), 2))
    }
  }
  return encode_element(sdp_sequence(items))
}

export const decode_attribute_id_list = (bytes) => {
  const elements = decode_elements(bytes)
  if (elements instanceof Error) return elements
  if (elements.length !== 1 || elements[0].type !== SDP_DATA_TYPE.SEQUENCE) {
    return new Error('sdp: attribute id list must be a sequence')
  }
  const items = elements[0].elements.map((element) => {
    const value = Number(element.value)
    if (element.type !== SDP_DATA_TYPE.UINT) return new Error('sdp: attribute id entry must be unsigned')
    if (element.length === 2) return { id: value }
    if (element.length === 4) return { start: (value >>> 16) & 0xffff, end: value & 0xffff }
    return new Error('sdp: invalid attribute id width')
  })
  const failure = items.find((item) => item instanceof Error)
  return failure instanceof Error ? failure : items
}

export const uint_to_bytes = encode_big_endian
