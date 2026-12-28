import { test, assert } from 'test:runner'
import {
  MAX_PIXELS,
  MAX_SOURCE_SIDE,
  decode_icon,
  decode_pixmap,
  nearest_pixmap,
  scale_down,
  target_metrics,
  target_size,
  tint_icon,
} from '../src/icon/scale.js'

const fill = (width, height, pixel) => {
  const data = new Uint8Array(width * height * 4)
  for (let at = 0; at < data.length; at += 4) data.set(pixel, at)
  return data
}

test('decode_pixmap converts ARGB32 network order and enforces limits', () => {
  const icon = decode_pixmap([1, 1, Uint8Array.from([0x40, 0x11, 0x22, 0x33])])
  assert.equal(icon.width, 1)
  assert.deepEqual([...icon.rgba], [0x11, 0x22, 0x33, 0x40])
  assert.equal(decode_pixmap([1, 1, Uint8Array.from([0, 0, 0])]), null)
  assert.equal(decode_pixmap([0, 1, new Uint8Array(4)]), null)
  assert.equal(decode_pixmap([MAX_SOURCE_SIDE + 1, 1, new Uint8Array(0)]), null)
  assert.equal(decode_pixmap([1001, 1001, new Uint8Array(0)]), null)
  assert.equal(decode_pixmap(null), null)
})

test('nearest_pixmap picks the long side closest to the target and scales down', () => {
  const small = [16, 16, fill(16, 16, [255, 1, 2, 3])]
  const large = [48, 48, fill(48, 48, [255, 9, 9, 9])]
  assert.equal(nearest_pixmap([small, large], 22).width, 16)
  assert.equal(decode_icon([small, large], 22).width, 16)

  const only_large = [44, 44, fill(44, 44, [0, 0, 0, 0])]
  only_large[2].set([50, 200, 100, 50], 0)
  const scaled = decode_icon([only_large], 22)
  assert.equal(scaled.width, 22)
  assert.equal(scaled.height, 22)
  assert.equal(scaled.rgba.length, 22 * 22 * 4)
  assert.deepEqual([...scaled.rgba.slice(0, 4)], [200, 100, 50, 13])
})

test('scale_down keeps images already inside the target and handles non-square icons', () => {
  const icon = { width: 4, height: 2, rgba: fill(4, 2, [10, 20, 30, 255]) }
  assert.equal(scale_down(icon, 4), icon)
  const wide = scale_down(icon, 2)
  assert.equal(wide.width, 2)
  assert.equal(wide.height, 1)
  assert.equal(scale_down(null, 10), null)
})

test('target_metrics derives physical target size from bar height and display scale', () => {
  assert.equal(target_size({ height: 24, milli: 1000 }), 16)
  assert.equal(target_size({ height: 24, milli: 1500 }), 24)
  assert.equal(target_size({ height: 24, milli: 2000 }), 32)
  assert.equal(target_size({ height: 10, milli: 1000 }), 12, 'minimum target stays 12')
  assert.equal(target_size({ height: 2000, milli: 1000, max: 256 }), 256)
  const metrics = target_metrics({ height: 24, milli: 1500 })
  assert.equal(metrics.ratio, 1.5)
  assert.equal(metrics.size, 24)
  assert.equal(metrics.pad, 8)
})

test('tint_icon replaces rgb while preserving alpha', () => {
  const icon = { width: 2, height: 1, rgba: Uint8Array.from([10, 20, 30, 255, 40, 50, 60, 128]) }
  const tinted = tint_icon(icon, [1, 2, 3])
  assert.deepEqual([...tinted.rgba], [1, 2, 3, 255, 1, 2, 3, 128])
  assert.deepEqual([...icon.rgba], [10, 20, 30, 255, 40, 50, 60, 128], 'the source icon is not mutated')
  assert.equal(tint_icon(null), null)
})

test('the source pixel cap is one million pixels', () => {
  assert.equal(MAX_PIXELS, 1_000_000)
  assert.equal(MAX_SOURCE_SIDE, 512)
})
