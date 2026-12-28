// tagstruct — PulseAudio tagstruct writer and public decode re-exports.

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
  decode_utf8_text,
  encode_utf8_text,
  plist_value_bytes,
  valid_proplist_key,
  valid_utf8_text,
} from './tagwire.js'
import {
  encode_channel_map,
  encode_cvolume,
  encode_sample_spec,
  valid_volume,
} from './sample.js'

export { create_reader, decode_value, decode_utf8_text, valid_proplist_key, valid_utf8_text, plist_value_bytes } from './tagwire.js'

const MAX_U64 = (1n << 64n) - 1n
const MIN_I64 = -(1n << 63n)
const MAX_I64 = (1n << 63n) - 1n
const is_object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const clean = (message) => String(message).replace(/^pulse:\s*/, '')

const to_uint64 = (value, signed) => {
  let big = null
  if (typeof value === 'bigint') big = value
  else if (typeof value === 'number' && Number.isSafeInteger(value)) big = BigInt(value)
  if (big === null) return null
  if (signed) return big < MIN_I64 || big > MAX_I64 ? null : big
  return big < 0n || big > MAX_U64 ? null : big
}

export const create_writer = () => {
  let buffer = new Uint8Array(128)
  let length = 0
  let error = null

  const fail = (message) => {
    if (error === null) error = new Error(`pulse: ${clean(message)}`)
    return error
  }

  const ensure = (extra) => {
    if (length + extra <= buffer.length) return
    let size = buffer.length * 2
    while (size < length + extra) size *= 2
    const next = new Uint8Array(size)
    next.set(buffer.subarray(0, length))
    buffer = next
  }

  const put_u8 = (value) => {
    ensure(1)
    buffer[length] = value & 0xff
    length += 1
  }

  const put_u32 = (value) => {
    ensure(4)
    buffer[length] = (value >>> 24) & 0xff
    buffer[length + 1] = (value >>> 16) & 0xff
    buffer[length + 2] = (value >>> 8) & 0xff
    buffer[length + 3] = value & 0xff
    length += 4
  }

  const put_raw = (bytes) => {
    if (bytes.length === 0) return
    ensure(bytes.length)
    buffer.set(bytes, length)
    length += bytes.length
  }

  const put_u64 = (value) => {
    put_u32(Number((value >> 32n) & 0xffffffffn))
    put_u32(Number(value & 0xffffffffn))
  }

  const writer = {
    get error() {
      return error
    },
    u8(value) {
      if (error !== null) return
      if (!Number.isInteger(value) || value < 0 || value > 0xff) return fail('u8 out of range')
      put_u8(TAG_U8)
      put_u8(value)
    },
    u32(value) {
      if (error !== null) return
      if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) return fail('u32 out of range')
      put_u8(TAG_U32)
      put_u32(value)
    },
    u64(value) {
      if (error !== null) return
      const big = to_uint64(value, false)
      if (big === null) return fail('u64 out of range')
      put_u8(TAG_U64)
      put_u64(big)
    },
    s64(value) {
      if (error !== null) return
      const big = to_uint64(value, true)
      if (big === null) return fail('s64 out of range')
      put_u8(TAG_S64)
      put_u64(BigInt.asUintN(64, big))
    },
    usec(value) {
      if (error !== null) return
      const big = to_uint64(value, false)
      if (big === null) return fail('usec out of range')
      put_u8(TAG_USEC)
      put_u64(big)
    },
    boolean(value) {
      if (error !== null) return
      if (typeof value !== 'boolean') return fail('boolean expected')
      put_u8(value ? TAG_BOOLEAN_TRUE : TAG_BOOLEAN_FALSE)
    },
    string(value) {
      if (error !== null) return
      if (value === null) {
        put_u8(TAG_STRING_NULL)
        return
      }
      if (typeof value !== 'string' || !valid_utf8_text(value) || value.includes('\0')) {
        return fail('invalid string')
      }
      if (value.length > MAX_STRING_BYTES) return fail('string exceeds limit')
      const bytes = encode_utf8_text(value)
      if (bytes.length > MAX_STRING_BYTES) return fail('string exceeds limit')
      put_u8(TAG_STRING)
      put_raw(bytes)
      put_u8(0)
    },
    string_null() {
      if (error !== null) return
      put_u8(TAG_STRING_NULL)
    },
    arbitrary(value) {
      if (error !== null) return
      if (!(value instanceof Uint8Array)) return fail('arbitrary expects bytes')
      if (value.length > MAX_ARBITRARY_BYTES) return fail('arbitrary exceeds limit')
      put_u8(TAG_ARBITRARY)
      put_u32(value.length)
      put_raw(value)
    },
    sample_spec(spec) {
      if (error !== null) return
      const bytes = encode_sample_spec(spec)
      if (bytes instanceof Error) return fail(bytes.message)
      put_u8(TAG_SAMPLE_SPEC)
      put_raw(bytes)
    },
    channel_map(map) {
      if (error !== null) return
      const bytes = encode_channel_map(map)
      if (bytes instanceof Error) return fail(bytes.message)
      put_u8(TAG_CHANNEL_MAP)
      put_raw(bytes)
    },
    cvolume(cvolume) {
      if (error !== null) return
      const bytes = encode_cvolume(cvolume)
      if (bytes instanceof Error) return fail(bytes.message)
      put_u8(TAG_CVOLUME)
      put_raw(bytes)
    },
    volume(value) {
      if (error !== null) return
      if (!valid_volume(value)) return fail('invalid volume')
      put_u8(TAG_VOLUME)
      put_u32(value)
    },
    timeval(tv) {
      if (error !== null) return
      if (!is_object(tv) || !Number.isInteger(tv.sec) || !Number.isInteger(tv.usec)) return fail('invalid timeval')
      if (tv.sec < 0 || tv.sec > 0xffffffff || tv.usec < 0 || tv.usec > 0xffffffff) return fail('timeval out of range')
      put_u8(TAG_TIMEVAL)
      put_u32(tv.sec)
      put_u32(tv.usec)
    },
    proplist(proplist) {
      if (error !== null) return
      const entries = proplist instanceof Map ? [...proplist.entries()] : Array.isArray(proplist) ? proplist : null
      if (entries === null) return fail('proplist expects a Map or pair list')
      put_u8(TAG_PROPLIST)
      for (const entry of entries) {
        if (!Array.isArray(entry) || entry.length !== 2) return fail('proplist entry must be a pair')
        const [key, raw] = entry
        if (!valid_proplist_key(key)) return fail('invalid proplist key')
        const bytes = plist_value_bytes(raw)
        if (bytes instanceof Error) return fail(bytes.message)
        if (bytes.length > MAX_PROPERTY_BYTES) return fail('proplist value exceeds limit')
        writer.string(key)
        writer.u32(bytes.length)
        writer.arbitrary(bytes)
      }
      writer.string_null()
    },
    format_info(info) {
      if (error !== null) return
      if (!is_object(info) || !Number.isInteger(info.encoding) || info.encoding < 0 || info.encoding >= ENCODING_MAX) {
        return fail('invalid format info')
      }
      put_u8(TAG_FORMAT_INFO)
      writer.u8(info.encoding)
      writer.proplist(info.proplist ?? new Map())
    },
    bytes() {
      return error ?? buffer.slice(0, length)
    },
  }

  return writer
}
