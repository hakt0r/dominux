// render-clip-mask-pixmap — CPClipMask is a depth-1 pixmap, sampled at the
// destination position through the picture's clip origin. Xvfb is the reference.

import { assert, test } from 'test:runner'
import { picture_format } from 'rt:x11/server/pictures.js'
import { i16, request, send, u16, u32 } from './wire.js'
import {
  at,
  BLACK,
  change_mask,
  change_origin,
  clip_rectangles,
  composite,
  create_mask,
  fill,
  opaque,
  pixels_of,
  RED,
  set_mask_rect,
  setup,
  SIZE,
  solid,
  WHITE,
} from './fixtures/render-clip.js'

const HALF = { x: 0, y: 0, width: SIZE / 2, height: SIZE }
const RIGHT = { x: SIZE / 2, y: 0, width: SIZE / 2, height: SIZE }
const ROW = { x: 0, y: 2, width: SIZE, height: 2 }
const GLYPH_SET = 0x300030

const masked = () => {
  const opened = setup()
  create_mask(opened.state, opened.client)
  return opened
}

await test('a uniformly zero clip mask clips every pixel away', async () => {
  const { state, client, render } = masked()
  fill(state, client, render, WHITE)
  change_mask(state, client, render, 0x300022)
  fill(state, client, render, BLACK)

  const pixels = await pixels_of(state)
  assert.deepEqual(at(pixels, 0, 0), opaque(WHITE), 'the top-left survives')
  assert.deepEqual(at(pixels, SIZE - 1, SIZE - 1), opaque(WHITE), 'the bottom-right survives')
})

await test('a fully set clip mask lets the whole operation through', async () => {
  const { state, client, render } = masked()
  fill(state, client, render, WHITE)
  set_mask_rect(state, client, true, { x: 0, y: 0, width: SIZE, height: SIZE })
  change_mask(state, client, render, 0x300022)
  fill(state, client, render, BLACK)

  const pixels = await pixels_of(state)
  assert.deepEqual(at(pixels, 0, 0), opaque(BLACK), 'the top-left is painted')
  assert.deepEqual(at(pixels, SIZE - 1, SIZE - 1), opaque(BLACK), 'the bottom-right is painted')
})

await test('SetPictureClipRectangles replaces the clip mask', async () => {
  const { state, client, render } = masked()
  fill(state, client, render, WHITE)
  set_mask_rect(state, client, true, RIGHT)
  change_mask(state, client, render, 0x300022)
  clip_rectangles(state, client, render, [ROW])
  fill(state, client, render, BLACK)

  const pixels = await pixels_of(state)
  assert.deepEqual(at(pixels, 0, 2), opaque(BLACK), 'the rectangle, not the mask, clips the row')
  assert.deepEqual(at(pixels, 0, 0), opaque(WHITE), 'outside the row is untouched')
})

await test('the clip mask is sampled through the picture clip origin', async () => {
  const { state, client, render } = masked()
  fill(state, client, render, WHITE)
  set_mask_rect(state, client, true, HALF)
  change_mask(state, client, render, 0x300022)
  change_origin(state, client, render, { x: 2, y: 0 })
  fill(state, client, render, BLACK)

  const pixels = await pixels_of(state)
  assert.deepEqual(at(pixels, 0, 0), opaque(WHITE), 'the mask does not start at the destination origin')
  assert.deepEqual(at(pixels, 2, 0), opaque(BLACK), 'the mask starts at the clip origin')
  assert.deepEqual(at(pixels, 5, 0), opaque(BLACK), 'the shifted mask covers its full width')
  assert.deepEqual(at(pixels, 6, 0), opaque(WHITE), 'past the shifted mask is untouched')
})

await test('ChangePicture moves the origin of an existing clip mask', async () => {
  const { state, client, render } = masked()
  fill(state, client, render, WHITE)
  set_mask_rect(state, client, true, HALF)
  change_mask(state, client, render, 0x300022)
  fill(state, client, render, BLACK)
  change_origin(state, client, render, { x: 4, y: 0 })
  fill(state, client, render, RED)

  const pixels = await pixels_of(state)
  assert.deepEqual(at(pixels, 0, 0), opaque(BLACK), 'the original coverage stays')
  assert.deepEqual(at(pixels, 4, 0), opaque(RED), 'the moved mask paints its new coverage')
  assert.deepEqual(at(pixels, 7, 0), opaque(RED), 'the moved mask covers the far edge')
})

await test('Composite samples the clip mask at the destination, not the source', async () => {
  const { state, client, render } = masked()
  fill(state, client, render, WHITE)
  set_mask_rect(state, client, true, HALF)
  change_mask(state, client, render, 0x300022)
  solid(state, client, render, RED)
  composite(state, client, render, 3, 0x300024, 4, 0)

  const pixels = await pixels_of(state)
  assert.deepEqual(at(pixels, 0, 0), opaque(RED), 'the mask covers the destination half')
  assert.deepEqual(at(pixels, SIZE - 1, 0), opaque(WHITE), 'the source offset did not move the mask')
})

await test('CompositeGlyphs8 honours the destination clip mask', async () => {
  const { state, client, render } = masked()
  fill(state, client, render, WHITE)
  set_mask_rect(state, client, true, RIGHT)
  change_mask(state, client, render, 0x300022)
  solid(state, client, render, RED)
  send(state, client, request(render, 17, [...u32(GLYPH_SET), ...u32(picture_format(8).id)]))
  send(
    state,
    client,
    request(render, 20, [
      ...u32(GLYPH_SET),
      ...u32(1),
      ...u32(1),
      ...u16(SIZE),
      ...u16(SIZE),
      ...i16(0),
      ...i16(0),
      ...i16(SIZE),
      ...i16(0),
      ...new Uint8Array(SIZE * SIZE).fill(0xff),
    ]),
  )
  send(
    state,
    client,
    request(render, 23, [
      3,
      0,
      0,
      0,
      ...u32(0x300024),
      ...u32(0x300021),
      ...u32(0),
      ...u32(GLYPH_SET),
      ...i16(0),
      ...i16(0),
      1,
      0,
      0,
      0,
      ...i16(0),
      ...i16(0),
      1,
    ]),
  )

  const pixels = await pixels_of(state)
  assert.deepEqual(at(pixels, 0, 0), opaque(WHITE), 'the glyph is clipped away outside the mask')
  assert.deepEqual(at(pixels, SIZE - 1, 0), opaque(RED), 'the glyph is painted inside the mask')
})
