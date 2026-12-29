import { assert, test } from 'test:runner'
import { compose_status_icon, overlay_icon } from '../src/icon/composite.js'
import { target_metrics, tint_icon } from '../src/icon/scale.js'

const solid = (width, height, [r, g, b, a]) => {
  const rgba = new Uint8Array(width * height * 4)
  for (let at = 0; at < rgba.length; at += 4) rgba.set([r, g, b, a], at)
  return { width, height, rgba }
}

test('an opaque overlay replaces the base icon and leaves it unchanged', () => {
  const base = solid(2, 2, [255, 0, 0, 255])
  const overlay = solid(2, 2, [0, 0, 255, 255])
  const composed = overlay_icon(base, overlay)
  assert.deepEqual([...composed.rgba.slice(0, 4)], [0, 0, 255, 255])
  assert.equal(composed.width, 2)
  assert.deepEqual([...base.rgba.slice(0, 4)], [255, 0, 0, 255])
})

test('a translucent overlay blends straight alpha over the base', () => {
  const base = solid(1, 1, [0, 0, 0, 255])
  const overlay = solid(1, 1, [255, 255, 255, 128])
  const composed = overlay_icon(base, overlay)
  const [r, g, b, a] = composed.rgba
  assert.ok(r > 120 && r < 135)
  assert.equal(g, r)
  assert.equal(b, r)
  assert.equal(a, 255)
})

test('a transparent overlay pixel leaves the base pixel intact', () => {
  const base = solid(1, 1, [10, 20, 30, 200])
  const composed = overlay_icon(base, solid(1, 1, [255, 255, 255, 0]))
  assert.deepEqual([...composed.rgba], [10, 20, 30, 200])
})

test('an oversized overlay is scaled down to the base before compositing', () => {
  const base = solid(2, 2, [0, 0, 0, 255])
  const overlap = overlay_icon(base, solid(4, 4, [255, 0, 0, 255]))
  assert.equal(overlap.width, 2)
  assert.deepEqual([...overlap.rgba.slice(0, 4)], [255, 0, 0, 255])
})

test('a missing base still shows the overlay and a missing overlay keeps the base', () => {
  const overlay = solid(1, 1, [1, 2, 3, 255])
  const base = solid(1, 1, [4, 5, 6, 255])
  assert.equal(overlay_icon(null, overlay), overlay)
  assert.equal(overlay_icon(base, null), base)
  assert.equal(overlay_icon(null, null), null)
})

test('NeedsAttention prefers the attention icon, otherwise the base stays', () => {
  const base = solid(1, 1, [1, 1, 1, 255])
  const attention = solid(1, 1, [9, 9, 9, 255])
  const overlay = solid(1, 1, [0, 0, 255, 255])
  assert.deepEqual([...compose_status_icon({ icon: base, attention, overlay, status: 'Active' }).rgba.slice(0, 4)], [
    0,
    0,
    255,
    255,
  ])
  assert.deepEqual([
    ...compose_status_icon({ icon: base, attention, overlay, status: 'NeedsAttention' }).rgba.slice(0, 4),
  ], [0, 0, 255, 255])
  assert.equal(compose_status_icon({ icon: base, attention, overlay: null, status: 'NeedsAttention' }), attention)
  assert.equal(compose_status_icon({ icon: base, attention: null, overlay: null, status: 'NeedsAttention' }), base)
})

test('tint_icon keeps alpha while replacing colour and target_metrics respects HiDPI', () => {
  const tinted = tint_icon(solid(1, 1, [1, 2, 3, 128]), [200, 100, 50])
  assert.deepEqual([...tinted.rgba], [200, 100, 50, 128])
  assert.equal(target_metrics({ height: 24, milli: 1000 }).size, 16)
  assert.equal(target_metrics({ height: 24, milli: 2000 }).size, 32)
  assert.equal(target_metrics({ height: 48, milli: 1000 }).size, 32)
})
