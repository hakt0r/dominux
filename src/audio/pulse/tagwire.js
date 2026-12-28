// tagwire — low-level tagstruct field decode and shared text/key validation.

import {
  ENCODING_MAX,
  MAX_ARBITRARY_BYTES,
  MAX_PROPERTY_BYTES,
  MAX_STRING_BYTES,
  TAG_ARBITRARY,
  TAG_BOOLEAN_FALSE,
  TAG_BOOLEAN_TRUE,
  TAG_CHANNEL_MAP,
  TAG_CVOLUME,
  TAG_FORMAT_INFO,
  TAG_PROPLIST,
  TAG_S64,
  TAG_SAMPLE_SPEC,
  TAG_STRING,
  TAG_STRING_NULL,
  TAG_TIMEVAL,
  TAG_U32,
  TAG_U64,
  TAG_U8,
  TAG_USEC,
  TAG_VOLUME,
} from './constants.js'
import {
  decode_channel_map,
  decode_cvolume,
  decode_sample_spec,
} from './sample.js'

const ENCODER = new TextEncoder()
const DECODER = new TextDecoder('utf-8')
const U64_SIGN = 1n << 63n
const U64_MOD = 1n << 64n
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER)
const MIN_SAFE = BigInt(Number.MIN_SAFE_INTEGER)

const ok = (value, next) => ({ ok: true, value, next })
const partial = () => ({ ok: false, partial: true })
const failure = (message) => ({ ok: false, partial: false, error: new Error(`pulse: ${message}`) })
const narrow = (value) => (value >= MIN_SAFE && value <= MAX_SAFE ? Number(value) : value)

export const valid_utf8_text = (text) => {
  if (typeof text !== 'string') return false
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false
      index += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) return false
  }
  return true
}

export const encode_utf8_text = (text) => ENCODER.encode(text)

const valid_utf8_bytes = (bytes) => {
  let index = 0
  while (index < bytes.length) {
    const lead = bytes[index]
    if (lead < 0x80) {
      index += 1
      continue
    }
    let extra = 0
    let minimum = 0
    let code = 0
    if (lead >= 0xc2 && lead <= 0xdf) {
      extra = 1
      minimum = 0x80
      code = lead & 0x1f
    } else if (lead >= 0xe0 && lead <= 0xef) {
      extra = 2
      minimum = 0x800
      code = lead & 0x0f
    } else if (lead >= 0xf0 && lead <= 0xf4) {
      extra = 3
      minimum = 0x10000
      code = lead & 0x07
    } else {
      return false
    }
    if (index + extra >= bytes.length) return false
    for (let offset = 1; offset <= extra; offset += 1) {
      const continuation = bytes[index + offset]
      if ((continuation & 0xc0) !== 0x80) return false
      code = (code << 6) | (continuation & 0x3f)
    }
    if (code < minimum || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return false
    index += extra + 1
  }
  return true
}

export const decode_utf8_text = (bytes) => {
  if (!(bytes instanceof Uint8Array) || !valid_utf8_bytes(bytes)) return new Error('pulse: invalid UTF-8')
  return DECODER.decode(bytes)
}

export const valid_proplist_key = (key) => {
  if (typeof key !== 'string' || key.length === 0 || key.length > MAX_STRING_BYTES) return false
  for (let index = 0; index < key.length; index += 1) {
    const code = key.charCodeAt(index)
    if (code < 0x20 || code > 0x7e) return false
  }
  return true
}

export const plist_value_bytes = (value) => {
  if (value instanceof Uint8Array) return value
  if (typeof value !== 'string') return new Error('pulse: proplist value must be bytes or a string')
  if (!valid_utf8_text(value) || value.includes('\0')) return new Error('pulse: invalid proplist string')
  const body = ENCODER.encode(value)
  const bytes = new Uint8Array(body.length + 1)
  bytes.set(body)
  return bytes
}

const read_u32_at = (bytes, at) => {
  if (at >= bytes.length) return partial()
  if (bytes[at] !== TAG_U32) return failure('expected u32 tag')
  if (at + 5 > bytes.length) return partial()
  const value = ((bytes[at + 1] << 24) | (bytes[at + 2] << 16) | (bytes[at + 3] << 8) | bytes[at + 4]) >>> 0
  return ok(value, at + 5)
}

const read_u8_at = (bytes, at) => {
  if (at >= bytes.length) return partial()
  if (bytes[at] !== TAG_U8) return failure('expected u8 tag')
  if (at + 2 > bytes.length) return partial()
  return ok(bytes[at + 1], at + 2)
}

const read_big_at = (bytes, at, tag, signed) => {
  if (at >= bytes.length) return partial()
  if (bytes[at] !== tag) return failure('unexpected integer tag')
  if (at + 9 > bytes.length) return partial()
  let value = 0n
  for (let index = 0; index < 8; index += 1) value = (value << 8n) | BigInt(bytes[at + 1 + index])
  if (signed && value >= U64_SIGN) value -= U64_MOD
  return ok(narrow(value), at + 9)
}

const read_boolean_at = (bytes, at) => {
  if (at >= bytes.length) return partial()
  if (bytes[at] === TAG_BOOLEAN_TRUE) return ok(true, at + 1)
  if (bytes[at] === TAG_BOOLEAN_FALSE) return ok(false, at + 1)
  return failure('expected boolean tag')
}

const read_volume_at = (bytes, at) => {
  if (at >= bytes.length) return partial()
  if (bytes[at] !== TAG_VOLUME) return failure('expected volume tag')
  if (at + 5 > bytes.length) return partial()
  const value = ((bytes[at + 1] << 24) | (bytes[at + 2] << 16) | (bytes[at + 3] << 8) | bytes[at + 4]) >>> 0
  return ok(value, at + 5)
}

const read_timeval_at = (bytes, at) => {
  if (at >= bytes.length) return partial()
  if (bytes[at] !== TAG_TIMEVAL) return failure('expected timeval tag')
  if (at + 9 > bytes.length) return partial()
  const sec = ((bytes[at + 1] << 24) | (bytes[at + 2] << 16) | (bytes[at + 3] << 8) | bytes[at + 4]) >>> 0
  const usec = ((bytes[at + 5] << 24) | (bytes[at + 6] << 16) | (bytes[at + 7] << 8) | bytes[at + 8]) >>> 0
  return ok({ sec, usec }, at + 9)
}

const read_string_at = (bytes, at) => {
  if (at >= bytes.length) return partial()
  if (bytes[at] === TAG_STRING_NULL) return ok(null, at + 1)
  if (bytes[at] !== TAG_STRING) return failure('expected string tag')
  const start = at + 1
  const scan_end = Math.min(bytes.length, start + MAX_STRING_BYTES + 1)
  const end = bytes.subarray(start, scan_end).indexOf(0)
  if (end < 0) return bytes.length - start > MAX_STRING_BYTES ? failure('string exceeds limit') : partial()
  const text = decode_utf8_text(bytes.subarray(start, start + end))
  if (text instanceof Error) return failure('invalid UTF-8 in string')
  return ok(text, start + end + 1)
}

const read_arbitrary_at = (bytes, at, expected = null) => {
  if (at >= bytes.length) return partial()
  if (bytes[at] !== TAG_ARBITRARY) return failure('expected arbitrary tag')
  if (at + 5 > bytes.length) return partial()
  const length = ((bytes[at + 1] << 24) | (bytes[at + 2] << 16) | (bytes[at + 3] << 8) | bytes[at + 4]) >>> 0
  if (expected !== null && length !== expected) return failure('arbitrary length mismatch')
  if (length > MAX_ARBITRARY_BYTES) return failure('arbitrary exceeds limit')
  const start = at + 5
  if (start + length > bytes.length) return partial()
  return ok(bytes.slice(start, start + length), start + length)
}

const read_sample_spec_at = (bytes, at) => {
  if (at >= bytes.length) return partial()
  if (bytes[at] !== TAG_SAMPLE_SPEC) return failure('expected sample spec tag')
  return decode_sample_spec(bytes, at + 1)
}

const read_channel_map_at = (bytes, at) => {
  if (at >= bytes.length) return partial()
  if (bytes[at] !== TAG_CHANNEL_MAP) return failure('expected channel map tag')
  return decode_channel_map(bytes, at + 1)
}

const read_cvolume_at = (bytes, at) => {
  if (at >= bytes.length) return partial()
  if (bytes[at] !== TAG_CVOLUME) return failure('expected cvolume tag')
  return decode_cvolume(bytes, at + 1)
}

const read_proplist_at = (bytes, at) => {
  if (at >= bytes.length) return partial()
  if (bytes[at] !== TAG_PROPLIST) return failure('expected proplist tag')
  let cursor = at + 1
  const entries = new Map()
  for (;;) {
    const key = read_string_at(bytes, cursor)
    if (!key.ok) return key
    cursor = key.next
    if (key.value === null) break
    if (!valid_proplist_key(key.value)) return failure('invalid proplist key')
    const length = read_u32_at(bytes, cursor)
    if (!length.ok) return length
    cursor = length.next
    if (length.value > MAX_PROPERTY_BYTES) return failure('proplist value exceeds limit')
    const value = read_arbitrary_at(bytes, cursor, length.value)
    if (!value.ok) return value
    cursor = value.next
    entries.set(key.value, value.value)
  }
  return ok(entries, cursor)
}

const read_format_info_at = (bytes, at) => {
  if (at >= bytes.length) return partial()
  if (bytes[at] !== TAG_FORMAT_INFO) return failure('expected format info tag')
  const encoding = read_u8_at(bytes, at + 1)
  if (!encoding.ok) return encoding
  if (encoding.value >= ENCODING_MAX) return failure('invalid encoding')
  const proplist = read_proplist_at(bytes, encoding.next)
  if (!proplist.ok) return proplist
  return ok({ encoding: encoding.value, proplist: proplist.value }, proplist.next)
}

const read_value_at = (bytes, at) => {
  if (at >= bytes.length) return partial()
  switch (bytes[at]) {
    case TAG_STRING:
    case TAG_STRING_NULL:
      return read_string_at(bytes, at)
    case TAG_U32:
      return read_u32_at(bytes, at)
    case TAG_U8:
      return read_u8_at(bytes, at)
    case TAG_U64:
      return read_big_at(bytes, at, TAG_U64, false)
    case TAG_S64:
      return read_big_at(bytes, at, TAG_S64, true)
    case TAG_SAMPLE_SPEC:
      return read_sample_spec_at(bytes, at)
    case TAG_ARBITRARY:
      return read_arbitrary_at(bytes, at)
    case TAG_BOOLEAN_TRUE:
    case TAG_BOOLEAN_FALSE:
      return read_boolean_at(bytes, at)
    case TAG_TIMEVAL:
      return read_timeval_at(bytes, at)
    case TAG_USEC:
      return read_big_at(bytes, at, TAG_USEC, false)
    case TAG_CHANNEL_MAP:
      return read_channel_map_at(bytes, at)
    case TAG_CVOLUME:
      return read_cvolume_at(bytes, at)
    case TAG_PROPLIST:
      return read_proplist_at(bytes, at)
    case TAG_VOLUME:
      return read_volume_at(bytes, at)
    case TAG_FORMAT_INFO:
      return read_format_info_at(bytes, at)
    default:
      return failure('unknown tag')
  }
}

export const create_reader = (input, offset = 0) => {
  const bytes = input instanceof Uint8Array ? input : null
  const invalid = bytes === null
    ? failure('expected a Uint8Array')
    : !Number.isInteger(offset) || offset < 0 || offset > bytes.length
      ? failure('offset out of range')
      : null
  let position = invalid === null ? offset : 0
  const commit = (result) => {
    if (result.ok) position = result.next
    return result
  }
  const reader = {
    get position() {
      return position
    },
    remaining() {
      return bytes === null ? 0 : bytes.length - position
    },
    eof() {
      return bytes !== null && position >= bytes.length
    },
    read_string: () => (invalid ?? commit(read_string_at(bytes, position))),
    read_u8: () => (invalid ?? commit(read_u8_at(bytes, position))),
    read_u32: () => (invalid ?? commit(read_u32_at(bytes, position))),
    read_u64: () => (invalid ?? commit(read_big_at(bytes, position, TAG_U64, false))),
    read_s64: () => (invalid ?? commit(read_big_at(bytes, position, TAG_S64, true))),
    read_usec: () => (invalid ?? commit(read_big_at(bytes, position, TAG_USEC, false))),
    read_boolean: () => (invalid ?? commit(read_boolean_at(bytes, position))),
    read_volume: () => (invalid ?? commit(read_volume_at(bytes, position))),
    read_timeval: () => (invalid ?? commit(read_timeval_at(bytes, position))),
    read_arbitrary: (expected = null) => (invalid ?? commit(read_arbitrary_at(bytes, position, expected))),
    read_sample_spec: () => (invalid ?? commit(read_sample_spec_at(bytes, position))),
    read_channel_map: () => (invalid ?? commit(read_channel_map_at(bytes, position))),
    read_cvolume: () => (invalid ?? commit(read_cvolume_at(bytes, position))),
    read_proplist: () => (invalid ?? commit(read_proplist_at(bytes, position))),
    read_format_info: () => (invalid ?? commit(read_format_info_at(bytes, position))),
    read_value: () => (invalid ?? commit(read_value_at(bytes, position))),
  }
  return reader
}

export const decode_value = (bytes, offset = 0) => create_reader(bytes, offset).read_value()
