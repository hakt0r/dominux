import { assert, test } from 'test:runner'
import { adler32, crc32 } from '../src/icon/checksum.js'
import { decode_png, is_png, parse_png } from '../src/icon/png.js'
import { decode_bytes } from '../src/icon/decode.js'
import { overlay_icon } from '../src/icon/composite.js'
import { encode_png } from '../src/icon/uri.js'

export const encoder = new TextEncoder()
export const SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

export const from_hex = (text) => {
  const out = new Uint8Array(text.length / 2)
  for (let index = 0; index < out.length; index += 1) {
    out[index] = parseInt(text.slice(index * 2, index * 2 + 2), 16)
  }
  return out
}

export const from_base64 = (text) => {
  const binary = atob(text)
  const out = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) out[index] = binary.charCodeAt(index)
  return out
}

export const concat = (parts) => {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

export const pack_u32 = (out, at, value) => {
  out[at] = (value >>> 24) & 0xff
  out[at + 1] = (value >>> 16) & 0xff
  out[at + 2] = (value >>> 8) & 0xff
  out[at + 3] = value & 0xff
}

export const chunk = (type, data) => {
  const name = encoder.encode(type)
  const out = new Uint8Array(12 + data.length)
  pack_u32(out, 0, data.length)
  out.set(name, 4)
  out.set(data, 8)
  const check = new Uint8Array(4 + data.length)
  check.set(name, 0)
  check.set(data, 4)
  pack_u32(out, 8 + data.length, crc32(check))
  return out
}

export const ihdr_data = ({
  width,
  height,
  bit_depth = 8,
  color_type = 6,
  compression = 0,
  filter_method = 0,
  interlace = 0,
}) => {
  const data = new Uint8Array(13)
  const view = new DataView(data.buffer)
  view.setUint32(0, width)
  view.setUint32(4, height)
  data[8] = bit_depth
  data[9] = color_type
  data[10] = compression
  data[11] = filter_method
  data[12] = interlace
  return data
}

export const reverse_bits = (value, length) => {
  let result = 0
  for (let index = 0; index < length; index += 1) {
    result = (result << 1) | ((value >> index) & 1)
  }
  return result
}

export const bit_writer = () => {
  const bytes = []
  let buffer = 0
  let count = 0
  const align = () => {
    if (count === 0) return
    bytes.push(buffer & 0xff)
    buffer = 0
    count = 0
  }
  const write_bits = (value, bits) => {
    buffer |= (value & ((1 << bits) - 1)) << count
    count += bits
    while (count >= 8) {
      bytes.push(buffer & 0xff)
      buffer >>>= 8
      count -= 8
    }
  }
  const write_bytes = (input) => {
    align()
    for (const byte of input) bytes.push(byte)
  }
  return {
    write_bits,
    write_bytes,
    align,
    finish: () => {
      align()
      return Uint8Array.from(bytes)
    },
  }
}

export const canonical_codes = (lengths) => {
  const max_bits = Math.max(...lengths)
  const counts = new Array(max_bits + 1).fill(0)
  for (const length of lengths) {
    if (length > 0) counts[length] += 1
  }
  const next = new Array(max_bits + 1).fill(0)
  let code = 0
  for (let bits = 1; bits <= max_bits; bits += 1) {
    code = (code + counts[bits - 1]) << 1
    next[bits] = code
  }
  return lengths.map((length) => {
    if (length === 0) return null
    const value = next[length]
    next[length] += 1
    return { code: value, length }
  })
}

export const write_symbol = (writer, codes, symbol) => {
  const entry = codes[symbol]
  writer.write_bits(reverse_bits(entry.code, entry.length), entry.length)
}

export const fixed_literal_codes = () => {
  const lengths = new Array(288).fill(8)
  for (let index = 144; index < 256; index += 1) lengths[index] = 9
  for (let index = 256; index < 280; index += 1) lengths[index] = 7
  return canonical_codes(lengths)
}

export const FIXED_LITERAL = fixed_literal_codes()
export const FIXED_DISTANCE = canonical_codes(new Array(32).fill(5))

export const fixed_block = (data) => {
  const writer = bit_writer()
  writer.write_bits(1, 1)
  writer.write_bits(1, 2)
  for (const byte of data) write_symbol(writer, FIXED_LITERAL, byte)
  write_symbol(writer, FIXED_LITERAL, 256)
  return writer.finish()
}

export const dynamic_block = (data) => {
  const writer = bit_writer()
  writer.write_bits(1, 1)
  writer.write_bits(2, 2)
  writer.write_bits(29, 5)
  writer.write_bits(29, 5)
  writer.write_bits(14, 4)
  const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]
  const code_lengths = new Array(19).fill(0)
  code_lengths[0] = 2
  code_lengths[1] = 2
  code_lengths[8] = 2
  code_lengths[9] = 2
  for (let index = 0; index < 18; index += 1) writer.write_bits(code_lengths[order[index]], 3)
  const code_codes = canonical_codes(code_lengths)
  for (let index = 0; index < 255; index += 1) write_symbol(writer, code_codes, 8)
  write_symbol(writer, code_codes, 9)
  write_symbol(writer, code_codes, 9)
  for (let index = 0; index < 29; index += 1) write_symbol(writer, code_codes, 0)
  write_symbol(writer, code_codes, 1)
  for (let index = 0; index < 29; index += 1) write_symbol(writer, code_codes, 0)
  const literal_lengths = new Array(286).fill(0)
  for (let index = 0; index < 255; index += 1) literal_lengths[index] = 8
  literal_lengths[255] = 9
  literal_lengths[256] = 9
  const literal_codes = canonical_codes(literal_lengths)
  for (const byte of data) write_symbol(writer, literal_codes, byte)
  write_symbol(writer, literal_codes, 256)
  return writer.finish()
}

export const wrap_zlib = (raw, plain) => {
  const out = new Uint8Array(2 + raw.length + 4)
  out[0] = 0x78
  out[1] = 0x01
  out.set(raw, 2)
  const check = adler32(plain)
  const at = 2 + raw.length
  out[at] = (check >>> 24) & 0xff
  out[at + 1] = (check >>> 16) & 0xff
  out[at + 2] = (check >>> 8) & 0xff
  out[at + 3] = check & 0xff
  return out
}

export const stored_zlib = (data) => {
  const block_size = 65535
  const blocks = Math.max(1, Math.ceil(data.length / block_size))
  const writer = bit_writer()
  for (let block = 0; block < blocks; block += 1) {
    const start = block * block_size
    const end = Math.min(data.length, start + block_size)
    const size = end - start
    writer.write_bits(block === blocks - 1 ? 1 : 0, 1)
    writer.write_bits(0, 2)
    writer.align()
    writer.write_bytes(Uint8Array.from([size & 0xff, (size >> 8) & 0xff, ~size & 0xff, (~size >> 8) & 0xff]))
    writer.write_bytes(data.subarray(start, end))
  }
  return wrap_zlib(writer.finish(), data)
}

export const compress = (data, mode) => {
  if (mode === 'stored') return stored_zlib(data)
  if (mode === 'fixed') return wrap_zlib(fixed_block(data), data)
  return wrap_zlib(dynamic_block(data), data)
}

export const paeth = (left, up, upper_left) => {
  const estimate = left + up - upper_left
  const d_left = Math.abs(estimate - left)
  const d_up = Math.abs(estimate - up)
  const d_upper = Math.abs(estimate - upper_left)
  if (d_left <= d_up && d_left <= d_upper) return left
  if (d_up <= d_upper) return up
  return upper_left
}

export const predict = (filter, left, up, upper_left) => {
  if (filter === 0) return 0
  if (filter === 1) return left
  if (filter === 2) return up
  if (filter === 3) return (left + up) >> 1
  return paeth(left, up, upper_left)
}

export const apply_filter = (filter, row, previous, bpp) => {
  const out = new Uint8Array(row.length)
  for (let x = 0; x < row.length; x += 1) {
    const left = x >= bpp ? row[x - bpp] : 0
    const up = previous === null ? 0 : previous[x]
    const upper_left = previous !== null && x >= bpp ? previous[x - bpp] : 0
    out[x] = (row[x] - predict(filter, left, up, upper_left)) & 0xff
  }
  return out
}

export const channels_of = (color_type) => ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[color_type] ?? 1)

export const scanlines_of = (rows, filters, bpp) => {
  const list = Array.isArray(filters) ? filters : [filters]
  const row_bytes = rows[0].length
  const out = new Uint8Array(rows.length * (row_bytes + 1))
  for (let y = 0; y < rows.length; y += 1) {
    const filter = list[y % list.length]
    const at = y * (row_bytes + 1)
    out[at] = filter
    const previous = y > 0 ? rows[y - 1] : null
    out.set(apply_filter(filter, rows[y], previous, bpp), at + 1)
  }
  return out
}

export const build_png = ({
  width,
  height,
  bit_depth = 8,
  color_type = 6,
  rows = null,
  filters = [0],
  palette = null,
  trns = null,
  mode = 'stored',
  split_idat = false,
  before_idat = [],
  after_idat = [],
  interlace = 0,
  compression = 0,
  filter_method = 0,
  scanlines = null,
  compressed = null,
  iend = true,
  iend_data = new Uint8Array(0),
}) => {
  const bpp = Math.max(1, Math.ceil((channels_of(color_type) * bit_depth) / 8))
  const raw = scanlines ?? (compressed === null ? scanlines_of(rows, filters, bpp) : null)
  const payload = compressed ?? compress(raw, mode)
  const parts = [
    SIGNATURE,
    chunk('IHDR', ihdr_data({ width, height, bit_depth, color_type, compression, filter_method, interlace })),
  ]
  if (palette !== null) parts.push(chunk('PLTE', palette))
  if (trns !== null) parts.push(chunk('tRNS', trns))
  for (const [type, data] of before_idat) parts.push(chunk(type, data))
  if (split_idat && payload.length > 1) {
    const middle = Math.floor(payload.length / 2)
    parts.push(chunk('IDAT', payload.subarray(0, middle)))
    parts.push(chunk('IDAT', payload.subarray(middle)))
  } else {
    parts.push(chunk('IDAT', payload))
  }
  for (const [type, data] of after_idat) parts.push(chunk(type, data))
  if (iend) parts.push(chunk('IEND', iend_data))
  return concat(parts)
}

export const rgba_rows = (width, height, pixel) => {
  const rows = []
  for (let y = 0; y < height; y += 1) {
    const row = new Uint8Array(width * 4)
    for (let x = 0; x < width; x += 1) row.set(pixel(x, y), x * 4)
    rows.push(row)
  }
  return rows
}

export const flatten_rows = (rows) => concat(rows)

export const palette_row = (indices, bit_depth) => {
  if (bit_depth === 8) return Uint8Array.from(indices)
  const out = new Uint8Array(Math.ceil((indices.length * bit_depth) / 8))
  const per_byte = 8 / bit_depth
  for (let at = 0; at < indices.length; at += 1) {
    const byte_at = Math.floor(at / per_byte)
    const shift = 8 - bit_depth - (at % per_byte) * bit_depth
    out[byte_at] |= (indices[at] & ((1 << bit_depth) - 1)) << shift
  }
  return out
}

export const expect_error = (value, message) => {
  assert.ok(value instanceof Error, message)
}
