import { test, assert } from 'test:runner'
import { adler32, crc32 } from '../src/icon/checksum.js'
import { decode_png, is_png, parse_png } from '../src/icon/png.js'
import { decode_bytes } from '../src/icon/decode.js'
import { overlay_icon } from '../src/icon/composite.js'
import { encode_png } from '../src/icon/uri.js'

const encoder = new TextEncoder()
const SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const from_hex = (text) => {
  const out = new Uint8Array(text.length / 2)
  for (let index = 0; index < out.length; index += 1) {
    out[index] = parseInt(text.slice(index * 2, index * 2 + 2), 16)
  }
  return out
}

const from_base64 = (text) => {
  const binary = atob(text)
  const out = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) out[index] = binary.charCodeAt(index)
  return out
}

const concat = (parts) => {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

const pack_u32 = (out, at, value) => {
  out[at] = (value >>> 24) & 0xff
  out[at + 1] = (value >>> 16) & 0xff
  out[at + 2] = (value >>> 8) & 0xff
  out[at + 3] = value & 0xff
}

const chunk = (type, data) => {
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

const ihdr_data = ({
  width, height, bit_depth = 8, color_type = 6, compression = 0, filter_method = 0, interlace = 0,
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

const reverse_bits = (value, length) => {
  let result = 0
  for (let index = 0; index < length; index += 1) {
    result = (result << 1) | ((value >> index) & 1)
  }
  return result
}

const bit_writer = () => {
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
  return { write_bits, write_bytes, align, finish: () => { align(); return Uint8Array.from(bytes) } }
}

const canonical_codes = (lengths) => {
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

const write_symbol = (writer, codes, symbol) => {
  const entry = codes[symbol]
  writer.write_bits(reverse_bits(entry.code, entry.length), entry.length)
}

const fixed_literal_codes = () => {
  const lengths = new Array(288).fill(8)
  for (let index = 144; index < 256; index += 1) lengths[index] = 9
  for (let index = 256; index < 280; index += 1) lengths[index] = 7
  return canonical_codes(lengths)
}

const FIXED_LITERAL = fixed_literal_codes()
const FIXED_DISTANCE = canonical_codes(new Array(32).fill(5))

const fixed_block = (data) => {
  const writer = bit_writer()
  writer.write_bits(1, 1)
  writer.write_bits(1, 2)
  for (const byte of data) write_symbol(writer, FIXED_LITERAL, byte)
  write_symbol(writer, FIXED_LITERAL, 256)
  return writer.finish()
}

const dynamic_block = (data) => {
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

const wrap_zlib = (raw, plain) => {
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

const stored_zlib = (data) => {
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

const compress = (data, mode) => {
  if (mode === 'stored') return stored_zlib(data)
  if (mode === 'fixed') return wrap_zlib(fixed_block(data), data)
  return wrap_zlib(dynamic_block(data), data)
}

const paeth = (left, up, upper_left) => {
  const estimate = left + up - upper_left
  const d_left = Math.abs(estimate - left)
  const d_up = Math.abs(estimate - up)
  const d_upper = Math.abs(estimate - upper_left)
  if (d_left <= d_up && d_left <= d_upper) return left
  if (d_up <= d_upper) return up
  return upper_left
}

const predict = (filter, left, up, upper_left) => {
  if (filter === 0) return 0
  if (filter === 1) return left
  if (filter === 2) return up
  if (filter === 3) return (left + up) >> 1
  return paeth(left, up, upper_left)
}

const apply_filter = (filter, row, previous, bpp) => {
  const out = new Uint8Array(row.length)
  for (let x = 0; x < row.length; x += 1) {
    const left = x >= bpp ? row[x - bpp] : 0
    const up = previous === null ? 0 : previous[x]
    const upper_left = previous !== null && x >= bpp ? previous[x - bpp] : 0
    out[x] = (row[x] - predict(filter, left, up, upper_left)) & 0xff
  }
  return out
}

const channels_of = (color_type) => ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[color_type] ?? 1)

const scanlines_of = (rows, filters, bpp) => {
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

const build_png = ({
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

const rgba_rows = (width, height, pixel) => {
  const rows = []
  for (let y = 0; y < height; y += 1) {
    const row = new Uint8Array(width * 4)
    for (let x = 0; x < width; x += 1) row.set(pixel(x, y), x * 4)
    rows.push(row)
  }
  return rows
}

const flatten_rows = (rows) => concat(rows)

const palette_row = (indices, bit_depth) => {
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

const expect_error = (value, message) => {
  assert.ok(value instanceof Error, message)
}

test('decode_png decodes 8-bit RGBA through all five scanline filters', () => {
  const width = 4
  const height = 5
  const rows = rgba_rows(width, height, (x, y) => [
    (x * 50 + y * 7) & 0xff,
    (y * 60 + x * 3) & 0xff,
    (x + y) * 20,
    255 - (x + y) * 10,
  ])
  const bytes = build_png({ width, height, rows, filters: [0, 1, 2, 3, 4], mode: 'stored' })
  const icon = decode_png(bytes)
  assert.ok(!(icon instanceof Error))
  assert.equal(icon.width, width)
  assert.equal(icon.height, height)
  assert.deepEqual([...icon.rgba], [...flatten_rows(rows)])
})

test('decode_png decodes generated stored, fixed and dynamic deflate streams', () => {
  const width = 3
  const height = 2
  const rows = rgba_rows(width, height, (x, y) => [x * 80, y * 90, 40, 200])
  for (const mode of ['stored', 'fixed', 'dynamic']) {
    const icon = decode_png(build_png({ width, height, rows, mode }))
    assert.ok(!(icon instanceof Error), mode)
    assert.deepEqual([...icon.rgba], [...flatten_rows(rows)], mode)
  }
})

test('decode_png decodes grayscale, gray-alpha and RGB transparency', () => {
  const gray = decode_png(build_png({
    width: 3,
    height: 1,
    color_type: 0,
    rows: [Uint8Array.from([0, 128, 255])],
    trns: Uint8Array.from([0, 128]),
    mode: 'fixed',
  }))
  assert.deepEqual([...gray.rgba], [
    0, 0, 0, 255,
    128, 128, 128, 0,
    255, 255, 255, 255,
  ])

  const gray_alpha = decode_png(build_png({
    width: 2,
    height: 1,
    color_type: 4,
    rows: [Uint8Array.from([10, 255, 20, 128])],
    mode: 'dynamic',
  }))
  assert.deepEqual([...gray_alpha.rgba], [10, 10, 10, 255, 20, 20, 20, 128])

  const rgb = decode_png(build_png({
    width: 3,
    height: 1,
    color_type: 2,
    rows: [Uint8Array.from([10, 20, 30, 40, 50, 60, 10, 20, 30])],
    trns: Uint8Array.from([0, 10, 0, 20, 0, 30]),
    mode: 'stored',
  }))
  assert.deepEqual([...rgb.rgba], [
    10, 20, 30, 0,
    40, 50, 60, 255,
    10, 20, 30, 0,
  ])
})

test('decode_png unpacks 1, 2, 4 and 8-bit palettes with tRNS alpha', () => {
  const palette = Uint8Array.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0])
  for (const bit_depth of [1, 2, 4, 8]) {
    const count = bit_depth === 1 ? 2 : 4
    const entries = palette.subarray(0, count * 3)
    const trns = bit_depth === 1 ? Uint8Array.from([0]) : Uint8Array.from([0, 64, 128])
    const first = [0, 1, 2 % count, 3 % count, 0, 1, 2 % count, 3 % count]
    const second = [count - 1, 0, 1 % count, 2 % count, count - 1, 0, 1 % count, 2 % count]
    const rows = [palette_row(first, bit_depth), palette_row(second, bit_depth)]
    const bytes = build_png({
      width: 8,
      height: 2,
      bit_depth,
      color_type: 3,
      rows,
      palette: entries,
      trns,
      mode: 'fixed',
    })
    const icon = decode_png(bytes)
    assert.ok(!(icon instanceof Error), `depth ${bit_depth}`)
    const expected = []
    for (const indices of [first, second]) {
      for (const index of indices) {
        const at = index * 3
        const alpha = index < trns.length ? trns[index] : 255
        expected.push(entries[at], entries[at + 1], entries[at + 2], alpha)
      }
    }
    assert.deepEqual([...icon.rgba], expected, `depth ${bit_depth}`)
  }
})

test('decode_png decodes real zlib-produced PNG fixtures', () => {
  const fixed_png = from_hex(
    '89504e470d0a1a0a0000000d494844520000000200000002080600000072b60d2400000016' +
    '4944415478da63f8cfc0f01f081b1840349788dc7f00378005b88871a6150000000049454e44ae426082',
  )
  assert.equal(is_png(fixed_png), true)
  assert.equal(parse_png, decode_png)
  const small = decode_png(fixed_png)
  assert.ok(!(small instanceof Error))
  assert.deepEqual([...small.rgba], [
    255, 0, 0, 255,
    0, 255, 0, 128,
    0, 0, 255, 0,
    10, 20, 30, 255,
  ])

  const dynamic_png = from_base64(
    'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAA0UlEQVR42gXBi5ZCABRA0VuiQlETimpCFFpFE3r7' +
    '/686s7eICDN1SKRP+bMcBos1ziom3ea0cYUoxoSFvSBxAho/YvibsdyXZFnL8/xFNNfHC0KOuyOP5IKeNwSXD6' +
    'fbgM/DQMbhAT89UxQ17/LNpFbYPnUu3QwZLBHzdGNTvTg3fbrXGFtsQtXjqm9RrASx2h6794iqZ9HXXH6MDXt7' +
    'T+0UaP4VmfenxEOHm7lGncW4bs4hqLjv7oyTDnEmAek8ovUyRuuSVdiSp19ehYpZmvwDEUxWgXc0sF0AAAAASUVO' +
    'RK5CYII=',
  )
  const dynamic = decode_png(dynamic_png)
  assert.ok(!(dynamic instanceof Error))
  assert.equal(dynamic.width, 8)
  assert.equal(dynamic.height, 8)
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 8; x += 1) {
      const at = (y * 8 + x) * 4
      assert.deepEqual(
        [...dynamic.rgba.subarray(at, at + 4)],
        [(x * 17 + y * 3) % 64, (x * 5 + y * 11) % 64, (x * 7 + y * 13) % 64, 255],
      )
    }
  }

  const palette_png = from_hex(
    '89504e470d0a1a0a0000000d494844520000000800000002040300000097ba80de0000000f' +
    '504c5445ff000000ff000000ffffff000a141e2cc6d43d0000000574524e53004080ffc8bed1' +
    'f2fc000000124944415478da63605476106270566454060004eb00ff0632290a000000004945' +
    '4e44ae426082',
  )
  const palette_icon = decode_png(palette_png)
  assert.ok(!(palette_icon instanceof Error))
  const colors = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0], [10, 20, 30]]
  const alphas = [0, 64, 128, 255, 200]
  const indices = [0, 1, 2, 3, 4, 0, 1, 2, 4, 3, 2, 1, 0, 1, 2, 3]
  const expected = []
  for (const index of indices) expected.push(...colors[index], alphas[index])
  assert.deepEqual([...palette_icon.rgba], expected)
})

test('decode_png joins split IDAT chunks and ignores ancillary chunks', () => {
  const rows = rgba_rows(2, 2, (x, y) => [x * 100, y * 120, 50, 255])
  const bytes = build_png({
    width: 2,
    height: 2,
    rows,
    mode: 'fixed',
    split_idat: true,
    before_idat: [['tEXt', encoder.encode('Comment\0fixture')]],
    after_idat: [['tIME', Uint8Array.from([7, 230, 1, 1, 0, 0, 0])]],
  })
  const icon = decode_png(bytes)
  assert.ok(!(icon instanceof Error))
  assert.deepEqual([...icon.rgba], [...flatten_rows(rows)])
  const critical = build_png({
    width: 2,
    height: 2,
    rows,
    before_idat: [['ABCD', Uint8Array.from([1])]],
  })
  expect_error(decode_png(critical), 'unknown critical chunk is rejected')
})

test('decode_png rejects bad signatures, truncation, CRCs and chunk structure', () => {
  const rows = rgba_rows(2, 2, (x, y) => [x * 80, y * 60, 30, 255])
  const valid = build_png({ width: 2, height: 2, rows, mode: 'stored' })
  expect_error(decode_png(new Uint8Array(0)))
  expect_error(decode_png(SIGNATURE))
  const bad_signature = Uint8Array.from(valid)
  bad_signature[0] ^= 1
  assert.equal(is_png(bad_signature), false)
  expect_error(decode_png(bad_signature))
  expect_error(decode_png(valid.subarray(0, valid.length - 1)))
  expect_error(decode_png(valid.subarray(0, valid.length - 12)))

  const bad_crc = Uint8Array.from(valid)
  bad_crc[29] ^= 0x01
  expect_error(decode_png(bad_crc))
  const unchecked = decode_png(bad_crc, { check_crc: false })
  assert.ok(!(unchecked instanceof Error))
  assert.deepEqual([...unchecked.rgba], [...flatten_rows(rows)])

  const huge_length = Uint8Array.from(valid)
  pack_u32(huge_length, 8, 0xffffffff)
  expect_error(decode_png(huge_length))
  const overrun_length = Uint8Array.from(valid)
  pack_u32(overrun_length, 8, 1000)
  expect_error(decode_png(overrun_length))

  const not_first = concat([SIGNATURE, chunk('tEXt', encoder.encode('a\0b')), valid.subarray(8)])
  expect_error(decode_png(not_first))
  const bad_type = Uint8Array.from(valid)
  bad_type.set(encoder.encode('1234'), 12)
  expect_error(decode_png(bad_type))
  expect_error(decode_png(build_png({ width: 2, height: 2, rows, iend_data: Uint8Array.from([0]) })))
  expect_error(decode_png(build_png({
    width: 2,
    height: 2,
    rows,
    before_idat: [['IHDR', ihdr_data({ width: 2, height: 2 })]],
  })))
})

test('decode_png rejects unsupported IHDR fields, bad palettes and bad tRNS', () => {
  const rows = rgba_rows(2, 2, () => [1, 2, 3, 255])
  expect_error(decode_png(build_png({ width: 2, height: 2, rows, interlace: 1 })))
  expect_error(decode_png(build_png({ width: 2, height: 2, rows, compression: 1 })))
  expect_error(decode_png(build_png({ width: 2, height: 2, rows, filter_method: 1 })))
  expect_error(decode_png(build_png({ width: 2, height: 2, rows, color_type: 5 })))
  expect_error(decode_png(build_png({ width: 2, height: 2, rows, bit_depth: 16 })))
  const header_only = (data) => concat([SIGNATURE, chunk('IHDR', data), chunk('IEND', new Uint8Array(0))])
  expect_error(decode_png(header_only(ihdr_data({ width: 0, height: 1 }))))
  expect_error(decode_png(header_only(ihdr_data({ width: 1, height: 0 }))))
  expect_error(decode_png(header_only(ihdr_data({ width: 513, height: 1 }))))

  const palette_rows = [Uint8Array.from([0, 1])]
  expect_error(decode_png(build_png({ width: 2, height: 1, color_type: 3, rows: palette_rows })))
  expect_error(decode_png(build_png({
    width: 2, height: 1, color_type: 3, rows: palette_rows, palette: Uint8Array.from([1, 2, 3, 4]),
  })))
  expect_error(decode_png(build_png({
    width: 2, height: 1, color_type: 3, bit_depth: 1, rows: palette_rows,
    palette: Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9]),
  })))
  expect_error(decode_png(build_png({
    width: 2, height: 1, color_type: 0, rows: [Uint8Array.from([0, 1])],
    palette: Uint8Array.from([1, 2, 3]),
  })))
  expect_error(decode_png(build_png({
    width: 2, height: 1, color_type: 3, rows: palette_rows,
    palette: Uint8Array.from([1, 2, 3]), after_idat: [['PLTE', Uint8Array.from([1, 2, 3])]],
  })))
  expect_error(decode_png(build_png({
    width: 2, height: 1, color_type: 3, rows: [Uint8Array.from([0, 5])],
    palette: Uint8Array.from([1, 2, 3, 4, 5, 6]),
  })))

  expect_error(decode_png(build_png({
    width: 2, height: 1, color_type: 0, rows: [Uint8Array.from([0, 1])], trns: Uint8Array.from([0]),
  })))
  expect_error(decode_png(build_png({
    width: 2, height: 1, color_type: 0, rows: [Uint8Array.from([0, 1])], trns: Uint8Array.from([1, 0]),
  })))
  expect_error(decode_png(build_png({
    width: 2, height: 1, color_type: 2, rows: [Uint8Array.from([0, 1, 2, 3, 4, 5])],
    trns: Uint8Array.from([0, 0, 0]),
  })))
  expect_error(decode_png(build_png({
    width: 2, height: 1, color_type: 2, rows: [Uint8Array.from([0, 1, 2, 3, 4, 5])],
    trns: Uint8Array.from([1, 0, 0, 0, 0, 0]),
  })))
  expect_error(decode_png(build_png({
    width: 2, height: 1, color_type: 6, rows: [Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7])],
    trns: Uint8Array.from([0, 0]),
  })))
  expect_error(decode_png(build_png({
    width: 2, height: 1, color_type: 3, rows: palette_rows,
    trns: Uint8Array.from([0]),
  })))
  expect_error(decode_png(build_png({
    width: 2, height: 1, color_type: 3, rows: palette_rows,
    palette: Uint8Array.from([1, 2, 3]), trns: Uint8Array.from([0, 0]),
  })))
  expect_error(decode_png(build_png({
    width: 2, height: 1, color_type: 0, rows: [Uint8Array.from([0, 1])],
    after_idat: [['tRNS', Uint8Array.from([0, 0])]],
  })))
  expect_error(decode_png(build_png({
    width: 2, height: 1, color_type: 0, rows: [Uint8Array.from([0, 1])],
    trns: Uint8Array.from([0, 0]), before_idat: [['tRNS', Uint8Array.from([0, 0])]],
  })))
})

test('decode_png rejects bad filters, bad deflate, bad Adler, limits and bombs', () => {
  const width = 2
  const height = 1
  expect_error(decode_png(build_png({
    width, height, color_type: 6, scanlines: Uint8Array.from([5, 0, 0, 0, 0, 0, 0, 0, 0]),
  })))
  expect_error(decode_png(build_png({
    width, height, color_type: 6, scanlines: Uint8Array.from([0, 1, 2, 3, 0, 0, 0, 0]),
  })))
  expect_error(decode_png(build_png({ width, height, color_type: 6, compressed: Uint8Array.from([1, 2, 3]) })))

  const raw = Uint8Array.from([0, 1, 2, 3, 0, 0, 0, 0, 0])
  const good = wrap_zlib(fixed_block(raw), raw)
  const bad_adler = Uint8Array.from(good)
  bad_adler[bad_adler.length - 1] ^= 0xff
  expect_error(decode_png(build_png({ width, height, color_type: 6, compressed: bad_adler })))

  const rows = rgba_rows(10, 10, () => [1, 2, 3, 255])
  const big = build_png({ width: 10, height: 10, rows })
  expect_error(decode_png(big, { max_side: 5 }))
  expect_error(decode_png(big, { max_pixels: 50 }))
  expect_error(decode_png(big, { max_pixels: 0 }))

  const bomb = bit_writer()
  bomb.write_bits(1, 1)
  bomb.write_bits(1, 2)
  write_symbol(bomb, FIXED_LITERAL, 0)
  for (let index = 0; index < 400; index += 1) {
    write_symbol(bomb, FIXED_LITERAL, 285)
    write_symbol(bomb, FIXED_DISTANCE, 0)
  }
  write_symbol(bomb, FIXED_LITERAL, 256)
  const bomb_payload = wrap_zlib(bomb.finish(), new Uint8Array(0))
  expect_error(decode_png(build_png({ width, height, color_type: 6, compressed: bomb_payload })))
})

test('decode_bytes integrates PNG decoding, scaling, overlay and native fallback', async () => {
  const width = 4
  const height = 4
  const rows = rgba_rows(width, height, () => [10, 20, 30, 255])
  const bytes = build_png({ width, height, rows, mode: 'fixed' })
  const decoded = await decode_bytes(bytes)
  assert.equal(decoded.format, 'png')
  assert.equal(decoded.width, width)
  assert.equal(decoded.height, height)
  assert.deepEqual([...decoded.rgba], [...flatten_rows(rows)])

  const scaled = await decode_bytes(bytes, { target: 2 })
  assert.equal(scaled.width, 2)
  assert.equal(scaled.height, 2)
  assert.deepEqual([...scaled.rgba.slice(0, 4)], [10, 20, 30, 255])

  let native_calls = 0
  const native = async () => {
    native_calls += 1
    return new Error('native failed')
  }
  const fallback = await decode_bytes(bytes, { native })
  assert.equal(native_calls, 1)
  assert.ok(!(fallback instanceof Error))
  assert.equal(fallback.width, width)

  const preferred = await decode_bytes(bytes, {
    native: async () => ({ width: 1, height: 1, rgba: Uint8Array.from([9, 8, 7, 6]) }),
    target: 1,
  })
  assert.equal(preferred.width, 1)
  assert.deepEqual([...preferred.rgba], [9, 8, 7, 6])

  const overlay = { width: 2, height: 2, rgba: new Uint8Array(16).fill(255) }
  const composed = overlay_icon(scaled, overlay)
  assert.equal(composed.width, 2)
  assert.deepEqual([...composed.rgba.slice(0, 4)], [255, 255, 255, 255])

  const icon = {
    width: 2,
    height: 2,
    rgba: Uint8Array.from([255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 10, 20, 30, 255]),
  }
  const roundtrip = decode_png(encode_png(icon))
  assert.ok(!(roundtrip instanceof Error))
  assert.deepEqual([...roundtrip.rgba], [...icon.rgba])
})
