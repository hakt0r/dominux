// render clip — a ChangePicture clip-mask replaces the rectangle clip, so None
// stops clipping. xterm clears each text row this way; if the stale region
// survives, every later FillRectangles is clipped away and text accumulates.

import { assert, test } from 'test:runner'
import { ROOT_WINDOW } from '../src/server/state.js'
import { picture_format } from 'rt:x11/server/pictures.js'
import { drawable_image } from '../src/server/drawables.js'
import { renderer_of } from '../src/server/render_ops.js'
import { CP } from 'rt:x11/server/protocol/render.js'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { named_body, open_client, request, send, u16, u32 } from './wire.js'

const WINDOW = 0x200020
const PICTURE = 0x200021
const SIZE = 8
const ROW = 2

const headless = () => {
  const opened = open_client()
  opened.state.backend = { headless: true, display: { poll_fds: [] } }
  return opened
}

const render_of = (state, client) => {
  const reply = send(state, client, request(CORE.QueryExtension, 0, named_body('RENDER'))).bytes
  return reply[9]
}

const create_window = (state, client) =>
  send(
    state,
    client,
    request(CORE.CreateWindow, 0, [
      ...u32(WINDOW),
      ...u32(ROOT_WINDOW),
      ...u16(0),
      ...u16(0),
      ...u16(SIZE),
      ...u16(SIZE),
      ...u16(0),
      ...u16(1),
      ...u32(0),
      ...u32(0),
    ]),
  )

const create_picture = (state, client, render) =>
  send(state, client, request(render, 4, [...u32(PICTURE), ...u32(WINDOW), ...u32(picture_format(32).id), ...u32(0)]))

const fill_whole = (state, client, render, value) =>
  send(
    state,
    client,
    request(render, 26, [
      1,
      0,
      0,
      0,
      ...u32(PICTURE),
      ...u16(value),
      ...u16(value),
      ...u16(value),
      ...u16(0xffff),
      ...u16(0),
      ...u16(0),
      ...u16(SIZE),
      ...u16(SIZE),
    ]),
  )

const clip_row = (state, client, render) =>
  send(
    state,
    client,
    request(render, 6, [
      ...u32(PICTURE),
      ...u16(0),
      ...u16(0),
      ...u16(0),
      ...u16(0),
      ...u16(SIZE),
      ...u16(ROW),
    ]),
  )

const clear_clip = (state, client, render) =>
  send(state, client, request(render, 5, [...u32(PICTURE), ...u32(CP.ClipMask), ...u32(0)]))

const pixels_of = async (state) => {
  const renderer = renderer_of(state)
  await renderer.flush({ wait: true })
  const window = state.resources.get(WINDOW)
  return renderer.readback(drawable_image(state, window), { x: 0, y: 0, width: SIZE, height: SIZE })
}

const pixel_at = (pixels, x, y) => [...pixels.subarray((y * SIZE + x) * 4, (y * SIZE + x) * 4 + 4)]

await test('ChangePicture with a None clip-mask stops the rectangle clip from clipping', async () => {
  const { state, client } = headless()
  const render = render_of(state, client)
  create_window(state, client)
  create_picture(state, client, render)
  fill_whole(state, client, render, 0xffff)
  clip_row(state, client, render)
  fill_whole(state, client, render, 0)
  clear_clip(state, client, render)
  fill_whole(state, client, render, 0)

  const pixels = await pixels_of(state)
  assert.deepEqual(pixel_at(pixels, 0, 0), [0, 0, 0, 0xff], 'the clipped row is filled')
  assert.deepEqual(pixel_at(pixels, 5, ROW), [0, 0, 0, 0xff], 'the fill after the None clip-mask covers the next row')
  assert.deepEqual(pixel_at(pixels, 5, SIZE - 1), [0, 0, 0, 0xff], 'the fill reaches the bottom of the window')
})

await test('the rectangle clip still applies while the clip-mask is untouched', async () => {
  const { state, client } = headless()
  const render = render_of(state, client)
  create_window(state, client)
  create_picture(state, client, render)
  fill_whole(state, client, render, 0xffff)
  clip_row(state, client, render)
  fill_whole(state, client, render, 0)

  const pixels = await pixels_of(state)
  assert.deepEqual(pixel_at(pixels, 3, 0), [0, 0, 0, 0xff], 'inside the clip is filled')
  assert.deepEqual(pixel_at(pixels, 3, ROW), [0xff, 0xff, 0xff, 0xff], 'outside the clip keeps the previous pixels')
})
