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
    width: 2,
    height: 1,
    color_type: 3,
    rows: palette_rows,
    palette: Uint8Array.from([1, 2, 3, 4]),
  })))
  expect_error(decode_png(build_png({
    width: 2,
    height: 1,
    color_type: 3,
    bit_depth: 1,
    rows: palette_rows,
    palette: Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9]),
  })))
  expect_error(decode_png(build_png({
    width: 2,
    height: 1,
    color_type: 0,
    rows: [Uint8Array.from([0, 1])],
    palette: Uint8Array.from([1, 2, 3]),
  })))
  expect_error(decode_png(build_png({
    width: 2,
    height: 1,
    color_type: 3,
    rows: palette_rows,
    palette: Uint8Array.from([1, 2, 3]),
    after_idat: [['PLTE', Uint8Array.from([1, 2, 3])]],
  })))
  expect_error(decode_png(build_png({
    width: 2,
    height: 1,
    color_type: 3,
    rows: [Uint8Array.from([0, 5])],
    palette: Uint8Array.from([1, 2, 3, 4, 5, 6]),
  })))

  expect_error(decode_png(build_png({
    width: 2,
    height: 1,
    color_type: 0,
    rows: [Uint8Array.from([0, 1])],
    trns: Uint8Array.from([0]),
  })))
  expect_error(decode_png(build_png({
    width: 2,
    height: 1,
    color_type: 0,
    rows: [Uint8Array.from([0, 1])],
    trns: Uint8Array.from([1, 0]),
  })))
  expect_error(decode_png(build_png({
    width: 2,
    height: 1,
    color_type: 2,
    rows: [Uint8Array.from([0, 1, 2, 3, 4, 5])],
    trns: Uint8Array.from([0, 0, 0]),
  })))
  expect_error(decode_png(build_png({
    width: 2,
    height: 1,
    color_type: 2,
    rows: [Uint8Array.from([0, 1, 2, 3, 4, 5])],
    trns: Uint8Array.from([1, 0, 0, 0, 0, 0]),
  })))
  expect_error(decode_png(build_png({
    width: 2,
    height: 1,
    color_type: 6,
    rows: [Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7])],
    trns: Uint8Array.from([0, 0]),
  })))
  expect_error(decode_png(build_png({
    width: 2,
    height: 1,
    color_type: 3,
    rows: palette_rows,
    trns: Uint8Array.from([0]),
  })))
  expect_error(decode_png(build_png({
    width: 2,
    height: 1,
    color_type: 3,
    rows: palette_rows,
    palette: Uint8Array.from([1, 2, 3]),
    trns: Uint8Array.from([0, 0]),
  })))
  expect_error(decode_png(build_png({
    width: 2,
    height: 1,
    color_type: 0,
    rows: [Uint8Array.from([0, 1])],
    after_idat: [['tRNS', Uint8Array.from([0, 0])]],
  })))
  expect_error(decode_png(build_png({
    width: 2,
    height: 1,
    color_type: 0,
    rows: [Uint8Array.from([0, 1])],
    trns: Uint8Array.from([0, 0]),
    before_idat: [['tRNS', Uint8Array.from([0, 0])]],
  })))
})
test('decode_png rejects bad filters, bad deflate, bad Adler, limits and bombs', () => {
  const width = 2
  const height = 1
  expect_error(decode_png(build_png({
    width,
    height,
    color_type: 6,
    scanlines: Uint8Array.from([5, 0, 0, 0, 0, 0, 0, 0, 0]),
  })))
  expect_error(decode_png(build_png({
    width,
    height,
    color_type: 6,
    scanlines: Uint8Array.from([0, 1, 2, 3, 0, 0, 0, 0]),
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
