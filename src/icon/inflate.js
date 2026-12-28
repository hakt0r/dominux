import { adler32 } from './checksum.js'
import { bytes_of } from './bytes.js'
import {
  build_table,
  DISTANCE_BASE,
  DISTANCE_EXTRA,
  FIXED_DISTANCE,
  FIXED_LITERAL,
  LENGTH_BASE,
  LENGTH_EXTRA,
  ORDER,
} from './inflate-tables.js'
const DEFAULT_MAX_OUTPUT = 16 * 1024 * 1024
const WINDOW_MAX = 32768
const limit_of = (v) => {
  if (v === undefined || v === null) return DEFAULT_MAX_OUTPUT
  const parsed = Number(v)
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : new Error('inflate: invalid output limit')
}
const mark = (r, message) => {
  if (r.error === null) r.error = new Error(message)
  return false
}
const reader_of = (bytes, window) => ({ bytes, window, pos: 0, buffer: 0, count: 0, error: null })
const ensure = (r, bits) => {
  while (r.count < bits) {
    if (r.pos >= r.bytes.length) return false
    r.buffer |= r.bytes[r.pos] << r.count
    r.pos += 1
    r.count += 8
  }
  return true
}
const read_bits = (r, bits) => {
  if (r.error !== null) return 0
  if (!ensure(r, bits)) {
    mark(r, 'inflate: unexpected end of input')
    return 0
  }
  const value = r.buffer & ((1 << bits) - 1)
  r.buffer >>>= bits
  r.count -= bits
  return value
}
const read_byte = (r) => {
  if (r.error !== null) return 0
  if (r.count >= 8) {
    const v = r.buffer & 0xff
    r.buffer >>>= 8
    r.count -= 8
    return v
  }
  if (r.pos >= r.bytes.length) {
    mark(r, 'inflate: unexpected end of input')
    return 0
  }
  return r.bytes[r.pos++]
}
const align_byte = (r) => {
  const drop = r.count % 8
  r.buffer >>>= drop
  r.count -= drop
}
const decode_symbol = (r, table) => {
  let code = 0
  let first = 0
  let index = 0
  for (let length = 1; length <= table.max_bits; length += 1) {
    code |= read_bits(r, 1)
    if (r.error !== null) return -1
    const count = table.counts[length]
    if (code < first + count) return table.symbols[index + (code - first)]
    index += count
    first = (first + count) << 1
    code <<= 1
  }
  mark(r, 'inflate: invalid Huffman code')
  return -1
}
const ensure_output = (output, needed) => {
  if (needed > output.limit) return false
  if (needed <= output.bytes.length) return true
  let size = output.bytes.length
  while (size < needed) size = Math.min(output.limit, size * 2)
  const next = new Uint8Array(size)
  next.set(output.bytes.subarray(0, output.length))
  output.bytes = next
  return true
}
const push_byte = (output, value) => {
  if (!ensure_output(output, output.length + 1)) return false
  output.bytes[output.length++] = value
  return true
}
const copy_match = (output, distance, length) => {
  if (!ensure_output(output, output.length + length)) return false
  for (let i = 0; i < length; i += 1) {
    const at = output.length
    output.bytes[at] = output.bytes[at - distance]
    output.length = at + 1
  }
  return true
}
const read_stored = (r, output) => {
  align_byte(r)
  const length = read_byte(r) | (read_byte(r) << 8)
  const complement = read_byte(r) | (read_byte(r) << 8)
  if (r.error !== null) return false
  if ((length ^ 0xffff) !== complement) return mark(r, 'inflate: stored block length mismatch')
  if (!ensure_output(output, output.length + length)) return mark(r, 'inflate: output exceeds the limit')
  let left = length
  while (left > 0 && r.count >= 8) {
    output.bytes[output.length++] = r.buffer & 0xff
    r.buffer >>>= 8
    r.count -= 8
    left -= 1
  }
  const available = r.bytes.length - r.pos
  if (available < left) {
    if (available > 0) {
      output.bytes.set(r.bytes.subarray(r.pos, r.pos + available), output.length)
      output.length += available
      r.pos += available
    }
    return mark(r, 'inflate: unexpected end of input')
  }
  output.bytes.set(r.bytes.subarray(r.pos, r.pos + left), output.length)
  output.length += left
  r.pos += left
  return true
}
const read_compressed = (r, output, literal_table, distance_table) => {
  for (;;) {
    const symbol = decode_symbol(r, literal_table)
    if (r.error !== null) return false
    if (symbol < 256) {
      if (!push_byte(output, symbol)) return mark(r, 'inflate: output exceeds the limit')
      continue
    }
    if (symbol === 256) return true
    if (symbol > 285) return mark(r, 'inflate: invalid length code')
    const lc = symbol - 257
    const length = LENGTH_BASE[lc] + read_bits(r, LENGTH_EXTRA[lc])
    if (r.error !== null) return false
    const ds = decode_symbol(r, distance_table)
    if (r.error !== null) return false
    if (ds > 29) return mark(r, 'inflate: invalid distance code')
    const distance = DISTANCE_BASE[ds] + read_bits(r, DISTANCE_EXTRA[ds])
    if (r.error !== null) return false
    if (distance > output.length || distance > r.window) return mark(r, 'inflate: distance exceeds the decode window')
    if (!copy_match(output, distance, length)) return mark(r, 'inflate: output exceeds the limit')
  }
}
const read_dynamic_tables = (r) => {
  const literal_count = read_bits(r, 5) + 257
  const distance_count = read_bits(r, 5) + 1
  const code_count = read_bits(r, 4) + 4
  if (r.error !== null) return null
  if (literal_count > 286 || distance_count > 30) {
    mark(r, 'inflate: too many length or distance symbols')
    return null
  }
  const code_lengths = new Uint8Array(19)
  for (let i = 0; i < code_count; i += 1) code_lengths[ORDER[i]] = read_bits(r, 3)
  if (r.error !== null) return null
  const code_table = build_table(code_lengths, 7, 'complete')
  if (code_table instanceof Error) {
    r.error = code_table
    return null
  }
  const lengths = new Uint8Array(literal_count + distance_count)
  let at = 0
  while (at < lengths.length) {
    const symbol = decode_symbol(r, code_table)
    if (r.error !== null) return null
    if (symbol < 16) {
      lengths[at++] = symbol
      continue
    }
    if (symbol === 16 && at === 0) {
      mark(r, 'inflate: code length repeat has no previous entry')
      return null
    }
    const repeat = (symbol === 16 ? 3 : symbol === 17 ? 3 : 11) +
      read_bits(r, symbol === 16 ? 2 : symbol === 17 ? 3 : 7)
    if (r.error !== null) return null
    if (at + repeat > lengths.length) {
      mark(r, 'inflate: code length repeat overflows the table')
      return null
    }
    lengths.fill(symbol === 16 ? lengths[at - 1] : 0, at, at + repeat)
    at += repeat
  }
  if (lengths[256] === 0) {
    mark(r, 'inflate: missing end-of-block code')
    return null
  }
  const literal_table = build_table(lengths.subarray(0, literal_count), 15, 'partial')
  if (literal_table instanceof Error) {
    r.error = literal_table
    return null
  }
  const distance_table = build_table(lengths.subarray(literal_count), 15, 'partial')
  if (distance_table instanceof Error) {
    r.error = distance_table
    return null
  }
  return { literal: literal_table, distance: distance_table }
}
const inflate_blocks = (r, output) => {
  for (;;) {
    const final = read_bits(r, 1) === 1
    const type = read_bits(r, 2)
    if (r.error !== null) return false
    if (type === 0) {
      if (!read_stored(r, output)) return false
    } else if (type === 1) {
      if (!read_compressed(r, output, FIXED_LITERAL, FIXED_DISTANCE)) return false
    } else if (type === 2) {
      const tables = read_dynamic_tables(r)
      if (tables === null || !read_compressed(r, output, tables.literal, tables.distance)) return false
    } else return mark(r, 'inflate: reserved block type')
    if (final) return true
  }
}
const inflate_stream = (bytes, limit, window) => {
  const reader = reader_of(bytes, window)
  const output = { bytes: new Uint8Array(Math.min(limit, 64)), length: 0, limit }
  if (!inflate_blocks(reader, output)) return reader.error ?? new Error('inflate: invalid stream')
  return { reader, output }
}
const adler_of = (bytes) =>
  ((bytes[bytes.length - 4] << 24) | (bytes[bytes.length - 3] << 16) | (bytes[bytes.length - 2] << 8) |
    bytes[bytes.length - 1]) >>> 0
const zlib_header_error = (bytes) => {
  const cmf = bytes[0]
  const flg = bytes[1]
  if ((cmf & 0x0f) !== 8) return 'inflate: unsupported zlib compression method'
  if ((cmf >> 4) > 7) return 'inflate: invalid zlib window size'
  if ((flg & 0x20) !== 0) return 'inflate: preset dictionaries are not supported'
  if (((cmf << 8) | flg) % 31 !== 0) return 'inflate: invalid zlib header check'
  return null
}
export const inflate_raw = (data, options = {}) => {
  const limit = limit_of(options.max_output)
  if (limit instanceof Error) return limit
  const result = inflate_stream(bytes_of(data), limit, options.window ?? WINDOW_MAX)
  return result instanceof Error ? result : result.output.bytes.subarray(0, result.output.length)
}
export const inflate_zlib = (data, options = {}) => {
  const bytes = bytes_of(data)
  if (bytes.length < 6) return new Error('inflate: truncated zlib stream')
  const header_error = zlib_header_error(bytes)
  if (header_error !== null) return new Error(header_error)
  const limit = limit_of(options.max_output)
  if (limit instanceof Error) return limit
  const payload = bytes.subarray(2, bytes.length - 4)
  const result = inflate_stream(payload, limit, 1 << ((bytes[0] >> 4) + 8))
  if (result instanceof Error) return result
  const { reader, output } = result
  align_byte(reader)
  if (reader.pos !== payload.length) return new Error('inflate: trailing bytes after the deflate stream')
  const out = output.bytes.subarray(0, output.length)
  if (options.check_adler !== false && adler32(out) !== adler_of(bytes)) return new Error('inflate: Adler-32 mismatch')
  return out
}
export const inflate = inflate_zlib
