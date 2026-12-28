import { adler32 } from './checksum.js'

const DEFAULT_MAX_OUTPUT = 16 * 1024 * 1024
const MIN_CAPACITY = 64
const WINDOW_MAX = 32768
const STORED_BLOCK = 0
const FIXED_BLOCK = 1
const DYNAMIC_BLOCK = 2
const LENGTH_BASE = Uint16Array.from([
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
  35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
])
const LENGTH_EXTRA = Uint8Array.from([
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
  3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
])
const DISTANCE_BASE = Uint16Array.from([
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
  257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
])
const DISTANCE_EXTRA = Uint8Array.from([
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
  7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
])
const CODE_LENGTH_ORDER = Uint8Array.from([
  16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
])

const bytes_of = (data) => {
  if (data instanceof Uint8Array) return data
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  if (typeof data === 'string') return new TextEncoder().encode(data)
  return Uint8Array.from(data ?? [])
}

const limit_of = (value) => {
  if (value === undefined || value === null) return DEFAULT_MAX_OUTPUT
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < 0) return new Error('inflate: invalid output limit')
  return parsed
}

const mark = (reader, message) => {
  if (reader.error === null) reader.error = new Error(message)
  return false
}

const make_reader = (bytes, window) => ({
  bytes,
  window,
  pos: 0,
  buffer: 0,
  count: 0,
  error: null,
})

const ensure = (reader, bits) => {
  while (reader.count < bits) {
    if (reader.pos >= reader.bytes.length) return false
    reader.buffer |= reader.bytes[reader.pos] << reader.count
    reader.pos += 1
    reader.count += 8
  }
  return true
}

const read_bits = (reader, bits) => {
  if (reader.error !== null) return 0
  if (!ensure(reader, bits)) {
    mark(reader, 'inflate: unexpected end of input')
    return 0
  }
  const value = reader.buffer & ((1 << bits) - 1)
  reader.buffer >>>= bits
  reader.count -= bits
  return value
}

const read_byte = (reader) => {
  if (reader.error !== null) return 0
  if (reader.count >= 8) {
    const value = reader.buffer & 0xff
    reader.buffer >>>= 8
    reader.count -= 8
    return value
  }
  if (reader.pos >= reader.bytes.length) {
    mark(reader, 'inflate: unexpected end of input')
    return 0
  }
  const value = reader.bytes[reader.pos]
  reader.pos += 1
  return value
}

const align_byte = (reader) => {
  const drop = reader.count % 8
  reader.buffer >>>= drop
  reader.count -= drop
}

const build_table = (lengths, max_bits, kind) => {
  const counts = new Uint16Array(max_bits + 1)
  let max_seen = 0
  for (let symbol = 0; symbol < lengths.length; symbol += 1) {
    const length = lengths[symbol]
    if (length > max_bits) return new Error('inflate: code length exceeds the Huffman limit')
    counts[length] += 1
    if (length > max_seen) max_seen = length
  }
  let left = 1
  for (let length = 1; length <= max_bits; length += 1) {
    left = (left << 1) - counts[length]
    if (left < 0) return new Error('inflate: over-subscribed Huffman table')
  }
  if (left > 0 && (kind === 'complete' || max_seen !== 1)) return new Error('inflate: incomplete Huffman table')
  const offsets = new Uint16Array(max_bits + 1)
  let total = 0
  for (let length = 1; length <= max_bits; length += 1) {
    offsets[length] = total
    total += counts[length]
  }
  const symbols = new Uint16Array(total)
  for (let symbol = 0; symbol < lengths.length; symbol += 1) {
    const length = lengths[symbol]
    if (length === 0) continue
    symbols[offsets[length]] = symbol
    offsets[length] += 1
  }
  return { counts, symbols, max_bits }
}

const fixed_lengths = () => {
  const lengths = new Uint8Array(288)
  lengths.fill(8, 0, 144)
  lengths.fill(9, 144, 256)
  lengths.fill(7, 256, 280)
  lengths.fill(8, 280, 288)
  return lengths
}

const FIXED_LITERAL = build_table(fixed_lengths(), 15, 'complete')
const FIXED_DISTANCE = build_table(new Uint8Array(32).fill(5), 15, 'complete')

const decode_symbol = (reader, table) => {
  let code = 0
  let first = 0
  let index = 0
  for (let length = 1; length <= table.max_bits; length += 1) {
    code |= read_bits(reader, 1)
    if (reader.error !== null) return -1
    const count = table.counts[length]
    if (code < first + count) return table.symbols[index + (code - first)]
    index += count
    first = (first + count) << 1
    code <<= 1
  }
  mark(reader, 'inflate: invalid Huffman code')
  return -1
}

const make_output = (limit) => ({
  bytes: new Uint8Array(Math.min(limit, MIN_CAPACITY)),
  length: 0,
  limit,
})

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
  output.bytes[output.length] = value
  output.length += 1
  return true
}

const copy_match = (output, distance, length) => {
  if (!ensure_output(output, output.length + length)) return false
  for (let index = 0; index < length; index += 1) {
    output.bytes[output.length] = output.bytes[output.length - distance]
    output.length += 1
  }
  return true
}

const read_stored = (reader, output) => {
  align_byte(reader)
  const length = read_byte(reader) | (read_byte(reader) << 8)
  const complement = read_byte(reader) | (read_byte(reader) << 8)
  if (reader.error !== null) return false
  if ((length ^ 0xffff) !== complement) return mark(reader, 'inflate: stored block length mismatch')
  if (!ensure_output(output, output.length + length)) return mark(reader, 'inflate: output exceeds the limit')
  while (length > 0 && reader.count >= 8) {
    output.bytes[output.length] = reader.buffer & 0xff
    reader.buffer >>>= 8
    reader.count -= 8
    output.length += 1
    length -= 1
  }
  const available = reader.bytes.length - reader.pos
  if (available < length) {
    if (available > 0) {
      output.bytes.set(reader.bytes.subarray(reader.pos, reader.pos + available), output.length)
      output.length += available
      reader.pos += available
    }
    return mark(reader, 'inflate: unexpected end of input')
  }
  output.bytes.set(reader.bytes.subarray(reader.pos, reader.pos + length), output.length)
  output.length += length
  reader.pos += length
  return true
}

const read_compressed = (reader, output, literal_table, distance_table) => {
  while (true) {
    const symbol = decode_symbol(reader, literal_table)
    if (reader.error !== null) return false
    if (symbol < 256) {
      if (!push_byte(output, symbol)) return mark(reader, 'inflate: output exceeds the limit')
      continue
    }
    if (symbol === 256) return true
    if (symbol > 285) return mark(reader, 'inflate: invalid length code')
    const length_code = symbol - 257
    const length = LENGTH_BASE[length_code] + read_bits(reader, LENGTH_EXTRA[length_code])
    if (reader.error !== null) return false
    const distance_symbol = decode_symbol(reader, distance_table)
    if (reader.error !== null) return false
    if (distance_symbol > 29) return mark(reader, 'inflate: invalid distance code')
    const distance = DISTANCE_BASE[distance_symbol] + read_bits(reader, DISTANCE_EXTRA[distance_symbol])
    if (reader.error !== null) return false
    if (distance > output.length || distance > reader.window) {
      return mark(reader, 'inflate: distance exceeds the decode window')
    }
    if (!copy_match(output, distance, length)) return mark(reader, 'inflate: output exceeds the limit')
  }
}

const read_dynamic_tables = (reader) => {
  const literal_count = read_bits(reader, 5) + 257
  const distance_count = read_bits(reader, 5) + 1
  const code_count = read_bits(reader, 4) + 4
  if (reader.error !== null) return null
  if (literal_count > 286 || distance_count > 30) {
    mark(reader, 'inflate: too many length or distance symbols')
    return null
  }
  const code_lengths = new Uint8Array(19)
  for (let index = 0; index < code_count; index += 1) {
    code_lengths[CODE_LENGTH_ORDER[index]] = read_bits(reader, 3)
  }
  if (reader.error !== null) return null
  const code_table = build_table(code_lengths, 7, 'complete')
  if (code_table instanceof Error) {
    reader.error = code_table
    return null
  }
  const lengths = new Uint8Array(literal_count + distance_count)
  let at = 0
  while (at < lengths.length) {
    const symbol = decode_symbol(reader, code_table)
    if (reader.error !== null) return null
    if (symbol < 16) {
      lengths[at] = symbol
      at += 1
      continue
    }
    if (symbol === 16 && at === 0) {
      mark(reader, 'inflate: code length repeat has no previous entry')
      return null
    }
    const repeat_bits = symbol === 16 ? 2 : symbol === 17 ? 3 : 7
    const repeat_base = symbol === 16 ? 3 : symbol === 17 ? 3 : 11
    const value = symbol === 16 ? lengths[at - 1] : 0
    const repeat = repeat_base + read_bits(reader, repeat_bits)
    if (reader.error !== null) return null
    if (at + repeat > lengths.length) {
      mark(reader, 'inflate: code length repeat overflows the table')
      return null
    }
    lengths.fill(value, at, at + repeat)
    at += repeat
  }
  if (lengths[256] === 0) {
    mark(reader, 'inflate: missing end-of-block code')
    return null
  }
  const literal_table = build_table(lengths.subarray(0, literal_count), 15, 'partial')
  if (literal_table instanceof Error) {
    reader.error = literal_table
    return null
  }
  const distance_table = build_table(lengths.subarray(literal_count), 15, 'partial')
  if (distance_table instanceof Error) {
    reader.error = distance_table
    return null
  }
  return { literal: literal_table, distance: distance_table }
}

const inflate_blocks = (reader, output) => {
  let final = false
  while (!final) {
    final = read_bits(reader, 1) === 1
    const type = read_bits(reader, 2)
    if (reader.error !== null) return false
    if (type === STORED_BLOCK) {
      if (!read_stored(reader, output)) return false
      continue
    }
    if (type === FIXED_BLOCK) {
      if (!read_compressed(reader, output, FIXED_LITERAL, FIXED_DISTANCE)) return false
      continue
    }
    if (type === DYNAMIC_BLOCK) {
      const tables = read_dynamic_tables(reader)
      if (tables === null) return false
      if (!read_compressed(reader, output, tables.literal, tables.distance)) return false
      continue
    }
    return mark(reader, 'inflate: reserved block type')
  }
  return true
}

export const inflate_raw = (data, options = {}) => {
  const bytes = bytes_of(data)
  const limit = limit_of(options.max_output)
  if (limit instanceof Error) return limit
  const window = options.window ?? WINDOW_MAX
  const reader = make_reader(bytes, window)
  const output = make_output(limit)
  if (!inflate_blocks(reader, output)) return reader.error ?? new Error('inflate: invalid stream')
  return output.bytes.subarray(0, output.length)
}

export const inflate_zlib = (data, options = {}) => {
  const bytes = bytes_of(data)
  if (bytes.length < 6) return new Error('inflate: truncated zlib stream')
  const cmf = bytes[0]
  const flg = bytes[1]
  if ((cmf & 0x0f) !== 8) return new Error('inflate: unsupported zlib compression method')
  if ((cmf >> 4) > 7) return new Error('inflate: invalid zlib window size')
  if ((flg & 0x20) !== 0) return new Error('inflate: preset dictionaries are not supported')
  if (((cmf << 8) | flg) % 31 !== 0) return new Error('inflate: invalid zlib header check')
  const limit = limit_of(options.max_output)
  if (limit instanceof Error) return limit
  const payload = bytes.subarray(2, bytes.length - 4)
  const window = 1 << ((cmf >> 4) + 8)
  const reader = make_reader(payload, window)
  const output = make_output(limit)
  if (!inflate_blocks(reader, output)) return reader.error ?? new Error('inflate: invalid stream')
  align_byte(reader)
  if (reader.pos !== payload.length) return new Error('inflate: trailing bytes after the deflate stream')
  const result = output.bytes.subarray(0, output.length)
  const expected = (
    (bytes[bytes.length - 4] << 24) |
    (bytes[bytes.length - 3] << 16) |
    (bytes[bytes.length - 2] << 8) |
    bytes[bytes.length - 1]
  ) >>> 0
  if (options.check_adler !== false && adler32(result) !== expected) {
    return new Error('inflate: Adler-32 mismatch')
  }
  return result
}

export const inflate = inflate_zlib
