import { assert, test } from 'test:runner'
import { adler32, crc32 } from '../src/icon/checksum.js'
import { decode_png, is_png, parse_png } from '../src/icon/png.js'
import { decode_bytes } from '../src/icon/decode.js'
import { overlay_icon } from '../src/icon/composite.js'
import { encode_png } from '../src/icon/uri.js'
import {
  apply_filter,
  bit_writer,
  build_png,
  canonical_codes,
  channels_of,
  chunk,
  compress,
  concat,
  dynamic_block,
  encoder,
  expect_error,
  fixed_block,
  FIXED_DISTANCE,
  FIXED_LITERAL,
  fixed_literal_codes,
  flatten_rows,
  from_base64,
  from_hex,
  ihdr_data,
  pack_u32,
  paeth,
  palette_row,
  predict,
  reverse_bits,
  rgba_rows,
  scanlines_of,
  SIGNATURE,
  stored_zlib,
  wrap_zlib,
  write_symbol,
} from './icon-png-helpers.js'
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
    0,
    0,
    0,
    255,
    128,
    128,
    128,
    0,
    255,
    255,
    255,
    255,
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
    10,
    20,
    30,
    0,
    40,
    50,
    60,
    255,
    10,
    20,
    30,
    0,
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
    255,
    0,
    0,
    255,
    0,
    255,
    0,
    128,
    0,
    0,
    255,
    0,
    10,
    20,
    30,
    255,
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
