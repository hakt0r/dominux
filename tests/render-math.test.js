// render-math — gradient direction, repeat wrapping and clip rectangle merging.

import { assert, test } from 'test:runner'
import { gradient_color, gradient_sample } from 'rt:x11/server/pictures.js'
import { merge_rects } from '../src/server/render_ops.js'

const FIXED = 65536
const stop = (x, red, green, blue, alpha = 0xffff) => ({ x: x * FIXED, red, green, blue, alpha })
const near = (actual, expected, tolerance = 0x400) => Math.abs(actual - expected) <= tolerance

const linear = () => ({
  type: 'linear',
  p1: { x: 0, y: 0 },
  p2: { x: 100 * FIXED, y: 0 },
  stops: [stop(0, 0xffff, 0, 0), stop(1, 0, 0, 0xffff)],
})

await test('a linear gradient follows p1 to p2, not the texture strip', () => {
  const source = linear()
  const start = gradient_color(source, 0, 40)
  const middle = gradient_color(source, 50, 40)
  const end = gradient_color(source, 100, 40)
  assert.ok(near(start.red, 0xffff) && near(start.blue, 0), 'left end is the first stop')
  assert.ok(near(end.blue, 0xffff) && near(end.red, 0), 'right end is the last stop')
  assert.ok(near(middle.red, middle.blue, 0x200), 'midpoint mixes both stops')
  const top = gradient_color(source, 50, 0)
  const bottom = gradient_color(source, 50, 80)
  assert.equal(top.red, bottom.red, 'gradient is constant perpendicular to its axis')
})

await test('linear repeat modes wrap instead of clamping', () => {
  const pad = gradient_color(linear(), 150, 0, 2)
  assert.ok(near(pad.blue, 0xffff) && near(pad.red, 0), 'RepeatPad holds the last stop')
  const normal = gradient_color(linear(), 200, 0, 1)
  assert.ok(near(normal.red, 0xffff) && near(normal.blue, 0), 'RepeatNormal restarts at the first stop')
  const wrapped = gradient_color(linear(), 125, 0, 1)
  const mirrored = gradient_color(linear(), 125, 0, 3)
  assert.ok(near(wrapped.red, 0xc000, 0x800), 'RepeatNormal is a quarter into the ramp')
  assert.ok(near(mirrored.blue, 0xc000, 0x800), 'RepeatReflect is three quarters into the ramp')
})

await test('radial and conical gradients are computed in pixel space', () => {
  const radial = {
    type: 'radial',
    inner: { x: 0, y: 0 },
    outer: { x: 0, y: 0 },
    innerRadius: 0,
    outerRadius: 10 * FIXED,
    stops: [stop(0, 0xffff, 0, 0), stop(1, 0, 0, 0xffff)],
  }
  assert.ok(near(gradient_color(radial, 0, 0).red, 0xffff), 'radial center is the inner stop')
  assert.ok(near(gradient_color(radial, 10, 0).blue, 0xffff), 'radial edge is the outer stop')

  const conical = {
    type: 'conical',
    center: { x: 0, y: 0 },
    angle: 0,
    stops: [stop(0, 0xffff, 0, 0), stop(1, 0, 0, 0xffff)],
  }
  const zero = gradient_color(conical, 10, 0)
  const half = gradient_color(conical, -10, 0)
  assert.ok(near(zero.red, 0xffff) && near(zero.blue, 0), 'conical angle zero is the first stop')
  assert.ok(near(half.red, 0x8000, 0x800) && near(half.blue, 0x8000, 0x800), 'half a turn mixes both stops')
})

await test('gradient sampling clamps to the stop range', () => {
  const stops = [stop(0, 0xffff, 0, 0), stop(1, 0, 0, 0xffff)]
  assert.equal(gradient_sample(stops, -1).red, 0xffff, 'below zero clamps to the first stop')
  assert.equal(gradient_sample(stops, 2).blue, 0xffff, 'above one clamps to the last stop')
})

await test('adjacent clip rectangles merge into one scissor', () => {
  const merged = merge_rects([
    { x: 0, y: 0, width: 10, height: 4 },
    { x: 0, y: 4, width: 10, height: 4 },
    { x: 20, y: 0, width: 10, height: 4 },
  ])
  assert.equal(merged.length, 2, 'two rects remain')
  assert.equal(merged[0].height, 8, 'the stacked pair became one rect')
})
