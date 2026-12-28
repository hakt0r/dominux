// render-shapes — trapezoids and triangles sample solid and gradient sources,
// keep their 16.16 precision and honour the source origin.

import { assert, test } from 'test:runner'
import { picture_format } from 'rt:x11/server/pictures.js'
import { i16, request, send, u16, u32 } from './wire.js'
import { at, clip_rectangles, fill, opaque, pixels_of, RED, setup, SIZE, solid, WHITE } from './fixtures/render-clip.js'

const GRADIENT = 0x300025
const fixed = (value) => Math.round(value * 65536)

const color = (red, green, blue, alpha = 0xffff) => [...u16(red), ...u16(green), ...u16(blue), ...u16(alpha)]

const linear_gradient = (state, client, render, id, p1, p2, stops) =>
  send(
    state,
    client,
    request(render, 34, [
      ...u32(id),
      ...u32(fixed(p1.x)),
      ...u32(fixed(p1.y)),
      ...u32(fixed(p2.x)),
      ...u32(fixed(p2.y)),
      ...u32(stops.length),
      ...stops.flatMap((stop) => u32(fixed(stop.t))),
      ...stops.flatMap((stop) => color(...stop.color)),
    ]),
  )

const trap = ({ top, bottom, leftTop, leftBottom, rightTop, rightBottom }) => [
  ...u32(fixed(top)),
  ...u32(fixed(bottom)),
  ...u32(fixed(leftTop.x)),
  ...u32(fixed(leftTop.y)),
  ...u32(fixed(leftBottom.x)),
  ...u32(fixed(leftBottom.y)),
  ...u32(fixed(rightTop.x)),
  ...u32(fixed(rightTop.y)),
  ...u32(fixed(rightBottom.x)),
  ...u32(fixed(rightBottom.y)),
]

const trapezoids = (state, client, render, { src, op = 1, maskFormat = 0, srcX = 0, srcY = 0, traps }) =>
  send(
    state,
    client,
    request(render, 10, [
      op,
      0,
      0,
      0,
      ...u32(src),
      ...u32(0x300021),
      ...u32(maskFormat),
      ...i16(srcX),
      ...i16(srcY),
      ...traps.flatMap(trap),
    ]),
  )

const triangles = (state, client, render, { src, op = 1, maskFormat = 0, srcX = 0, srcY = 0, points }) =>
  send(
    state,
    client,
    request(render, 11, [
      op,
      0,
      0,
      0,
      ...u32(src),
      ...u32(0x300021),
      ...u32(maskFormat),
      ...i16(srcX),
      ...i16(srcY),
      ...points.flatMap((point) => [...u32(fixed(point.x)), ...u32(fixed(point.y))]),
    ]),
  )

const SQUARE = [
  { x: 2, y: 1 },
  { x: 6, y: 1 },
  { x: 6, y: 5 },
  { x: 2, y: 1 },
  { x: 6, y: 5 },
  { x: 2, y: 5 },
]

const RGB_STOPS = [
  { t: 0, color: [0xffff, 0, 0, 0xffff] },
  { t: 1, color: [0, 0, 0xffff, 0xffff] },
]

await test('Trapezoids fills its geometry with a solid source', async () => {
  const { state, client, render } = setup()
  fill(state, client, render, WHITE)
  solid(state, client, render, RED)
  assert.equal(
    trapezoids(state, client, render, {
      src: 0x300024,
      traps: [{
        top: 1,
        bottom: 7,
        leftTop: { x: 1, y: 1 },
        leftBottom: { x: 1, y: 7 },
        rightTop: { x: 7, y: 1 },
        rightBottom: { x: 7, y: 7 },
      }],
    }),
    null,
  )
  const pixels = await pixels_of(state)
  assert.deepEqual(at(pixels, 1, 4), opaque(RED), 'left edge is painted')
  assert.deepEqual(at(pixels, 6, 4), opaque(RED), 'right edge is painted')
  assert.deepEqual(at(pixels, 4, 0), opaque(WHITE), 'above the trapezoid is untouched')
  assert.deepEqual(at(pixels, 0, 4), opaque(WHITE), 'left of the trapezoid is untouched')
})

await test('Triangles with a maskFormat rasterizes the union mask once', async () => {
  const { state, client, render } = setup()
  fill(state, client, render, WHITE)
  solid(state, client, render, RED)
  assert.equal(
    triangles(state, client, render, {
      src: 0x300024,
      maskFormat: picture_format(8).id,
      points: SQUARE,
    }),
    null,
  )
  const pixels = await pixels_of(state)
  assert.deepEqual(at(pixels, 3, 2), opaque(RED), 'the square interior is covered')
  assert.deepEqual(at(pixels, 5, 4), opaque(RED), 'the diagonal introduces no seam')
  assert.deepEqual(at(pixels, 1, 2), opaque(WHITE), 'outside the square is untouched')
})

await test('Triangles samples a gradient source across its geometry', async () => {
  const { state, client, render } = setup()
  fill(state, client, render, WHITE)
  linear_gradient(state, client, render, GRADIENT, { x: 0, y: 0 }, { x: 8, y: 0 }, RGB_STOPS)
  assert.equal(
    triangles(state, client, render, {
      src: GRADIENT,
      points: [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 4, y: 8 }],
    }),
    null,
  )
  const pixels = await pixels_of(state)
  const left = at(pixels, 1, 1)
  const right = at(pixels, 7, 1)
  assert.ok(left[2] > left[0] + 40, `the left side is red (got ${left})`)
  assert.ok(right[0] > right[2] + 40, `the right side is blue (got ${right})`)
})

await test('a shape keeps src-x/src-y as its source origin', async () => {
  const { state, client, render } = setup()
  fill(state, client, render, WHITE)
  linear_gradient(state, client, render, GRADIENT, { x: 0, y: 0 }, { x: 8, y: 0 }, RGB_STOPS)
  assert.equal(
    triangles(state, client, render, {
      src: GRADIENT,
      srcX: 4,
      points: [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 4, y: 8 }],
    }),
    null,
  )
  const pixels = await pixels_of(state)
  const origin = at(pixels, 1, 1)
  assert.ok(origin[0] > 40 && origin[2] > 40, `the shifted fill starts mid-gradient (got ${origin})`)
  const right = at(pixels, 6, 1)
  assert.ok(right[0] > right[2], 'the shifted right side reaches the blue end')
})

await test('Trapezoids keeps fractional top and bottom coverage', async () => {
  const { state, client, render } = setup()
  fill(state, client, render, WHITE)
  linear_gradient(state, client, render, GRADIENT, { x: 0, y: 0 }, { x: 8, y: 0 }, RGB_STOPS)
  assert.equal(
    trapezoids(state, client, render, {
      src: GRADIENT,
      traps: [{
        top: 0.5,
        bottom: 7.5,
        leftTop: { x: 1, y: 0.5 },
        leftBottom: { x: 1, y: 7.5 },
        rightTop: { x: 7, y: 0.5 },
        rightBottom: { x: 7, y: 7.5 },
      }],
    }),
    null,
  )
  const pixels = await pixels_of(state)
  const edge = at(pixels, 4, 0)
  assert.ok(edge[1] < 0xff, `the half-covered top row blends with white (got ${edge})`)
  const middle = at(pixels, 4, 4)
  assert.ok(middle[1] < 0x40, `the full row carries no white (got ${middle})`)
})

await test('a destination clip clips shape fills', async () => {
  const { state, client, render } = setup()
  fill(state, client, render, WHITE)
  solid(state, client, render, RED)
  clip_rectangles(state, client, render, [{ x: 0, y: 0, width: SIZE, height: 2 }])
  assert.equal(
    triangles(state, client, render, {
      src: 0x300024,
      points: SQUARE,
    }),
    null,
  )
  const pixels = await pixels_of(state)
  assert.deepEqual(at(pixels, 4, 1), opaque(RED), 'inside the clip is painted')
  assert.deepEqual(at(pixels, 4, 4), opaque(WHITE), 'outside the clip is untouched')
})
