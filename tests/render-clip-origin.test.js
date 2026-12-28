// render-clip-origin — a picture keeps one clip origin, and ChangePicture moves
// it after the rectangles are set. Xvfb is the reference for every assertion.

import { assert, test } from 'test:runner'
import { merge_rects } from '../src/server/render_ops.js'
import {
  at,
  BLACK,
  change_origin,
  change_repeat,
  clip_everything_away,
  clip_rectangles,
  fill,
  opaque,
  pixels_of,
  RED,
  setup,
  SIZE,
  WHITE,
} from './fixtures/render-clip.js'

const ROW = { x: 0, y: 2, width: SIZE, height: 2 }
const COLUMN = { x: 0, y: 0, width: 2, height: SIZE }

await test('ChangePicture without CPClipMask leaves the rectangle clip intact', async () => {
  const { state, client, render } = setup()
  fill(state, client, render, WHITE)
  clip_rectangles(state, client, render, [ROW])
  change_repeat(state, client, render)
  fill(state, client, render, BLACK)

  const pixels = await pixels_of(state)
  assert.deepEqual(at(pixels, 3, 0), opaque(WHITE), 'above the clip is untouched')
  assert.deepEqual(at(pixels, 3, 2), opaque(BLACK), 'inside the clip is filled')
  assert.deepEqual(at(pixels, 3, 5), opaque(WHITE), 'below the clip is untouched')
})

await test('an empty clip region clips every pixel away', async () => {
  const { state, client, render } = setup()
  fill(state, client, render, WHITE)
  clip_everything_away(state, client, render)
  fill(state, client, render, BLACK)

  const pixels = await pixels_of(state)
  assert.deepEqual(at(pixels, 0, 0), opaque(WHITE), 'the top-left is untouched')
  assert.deepEqual(at(pixels, SIZE - 1, SIZE - 1), opaque(WHITE), 'the bottom-right is untouched')
})

await test('SetPictureClipRectangles applies its own clip origin', async () => {
  const { state, client, render } = setup()
  fill(state, client, render, WHITE)
  clip_rectangles(state, client, render, [COLUMN], { x: 4, y: 0 })
  fill(state, client, render, BLACK)

  const pixels = await pixels_of(state)
  assert.deepEqual(at(pixels, 0, 0), opaque(WHITE), 'left of the moved column is untouched')
  assert.deepEqual(at(pixels, 4, 0), opaque(BLACK), 'the column starts at the clip origin')
  assert.deepEqual(at(pixels, 5, SIZE - 1), opaque(BLACK), 'the whole column follows the origin')
  assert.deepEqual(at(pixels, 6, 0), opaque(WHITE), 'right of the moved column is untouched')
})

await test('ChangePicture moves the origin of an existing rectangle clip', async () => {
  const { state, client, render } = setup()
  fill(state, client, render, WHITE)
  clip_rectangles(state, client, render, [COLUMN], { x: 4, y: 0 })
  fill(state, client, render, BLACK)
  change_origin(state, client, render, { x: 0, y: 0 })
  fill(state, client, render, RED)

  const pixels = await pixels_of(state)
  assert.deepEqual(at(pixels, 0, 0), opaque(RED), 'the moved clip paints the new column')
  assert.deepEqual(at(pixels, 4, 0), opaque(BLACK), 'the old column keeps what it painted')
  assert.deepEqual(at(pixels, 6, 0), opaque(WHITE), 'nothing outside either column is touched')
})

await test('a clip origin set after the rectangles moves the clip', async () => {
  const { state, client, render } = setup()
  fill(state, client, render, WHITE)
  clip_rectangles(state, client, render, [COLUMN])
  change_origin(state, client, render, { x: 4, y: 0 })
  fill(state, client, render, BLACK)

  const pixels = await pixels_of(state)
  assert.deepEqual(at(pixels, 0, 0), opaque(WHITE), 'the unshifted column is not painted')
  assert.deepEqual(at(pixels, 4, 0), opaque(BLACK), 'the shifted column is painted')
})

await test('the clip is intersected with the operation rectangle', async () => {
  const { state, client, render } = setup()
  fill(state, client, render, WHITE)
  clip_rectangles(state, client, render, [COLUMN])
  fill(state, client, render, BLACK, { x: 0, y: 0, width: SIZE, height: 2 })

  const pixels = await pixels_of(state)
  assert.deepEqual(at(pixels, 0, 1), opaque(BLACK), 'the intersection is painted')
  assert.deepEqual(at(pixels, 0, 2), opaque(WHITE), 'the clip stops the operation rectangle')
  assert.deepEqual(at(pixels, 4, 1), opaque(WHITE), 'the operation rectangle stops the clip')
})

await test('disjoint clip rectangles each apply', async () => {
  const { state, client, render } = setup()
  fill(state, client, render, WHITE)
  clip_rectangles(state, client, render, [
    { x: 0, y: 0, width: SIZE, height: 1 },
    { x: 0, y: SIZE - 1, width: SIZE, height: 1 },
  ])
  fill(state, client, render, BLACK)

  const pixels = await pixels_of(state)
  assert.deepEqual(at(pixels, 3, 0), opaque(BLACK), 'the first rectangle is painted')
  assert.deepEqual(at(pixels, 3, 3), opaque(WHITE), 'the gap is untouched')
  assert.deepEqual(at(pixels, 3, SIZE - 1), opaque(BLACK), 'the second rectangle is painted')
})

await test('merge_rects only ever unions adjacent rectangles exactly', () => {
  const merged = merge_rects([
    { x: 0, y: 0, width: 2, height: 2 },
    { x: 2, y: 0, width: 2, height: 2 },
    { x: 5, y: 5, width: 1, height: 1 },
  ])
  assert.deepEqual(merged, [
    { x: 0, y: 0, width: 4, height: 2 },
    { x: 5, y: 5, width: 1, height: 1 },
  ], 'a merge never covers a pixel outside the input rectangles')
})
