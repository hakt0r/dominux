// xfixes-clip — XFIXES region clips feed the GC and picture clip values that
// core drawing and RENDER actually consult.

import { assert, test } from 'test:runner'
import { ROOT_WINDOW } from '../src/server/state.js'
import { picture_format } from 'rt:x11/server/pictures.js'
import { drawable_image } from '../src/server/drawables.js'
import { renderer_of } from '../src/server/render_ops.js'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { XFIXES } from 'rt:x11/server/protocol/xfixes.js'
import { i16, named_body, open_client, request, send, u16, u32 } from './wire.js'

const headless = () => {
  const opened = open_client()
  opened.state.backend = { headless: true, display: { poll_fds: [] } }
  return opened
}

const major_of = (state, client) => send(state, client, request(CORE.QueryExtension, 0, named_body('XFIXES'))).bytes[9]

const create_region = (state, client, xfixes, id, rects) =>
  send(
    state,
    client,
    request(xfixes, XFIXES.CreateRegion, [
      ...u32(id),
      ...rects.flatMap((box) => [...i16(box.x), ...i16(box.y), ...u16(box.width), ...u16(box.height)]),
    ]),
  )

const fill_picture = (state, client, render, picture, value, size) =>
  send(
    state,
    client,
    request(render, 26, [
      1,
      0,
      0,
      0,
      ...u32(picture),
      ...u16(value),
      ...u16(value),
      ...u16(value),
      ...u16(0xffff),
      ...i16(0),
      ...i16(0),
      ...u16(size),
      ...u16(size),
    ]),
  )

const read_pixels = async (state, id, width, height) => {
  const renderer = renderer_of(state)
  await renderer.flush({ wait: true })
  return renderer.readback(drawable_image(state, state.resources.get(id)), { x: 0, y: 0, width, height })
}

const at = (pixels, width, x, y) => [...pixels.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)]

await test('SetGCClipRegion clips PutImage through the GC clip values', async () => {
  const { state, client } = headless()
  const xfixes = major_of(state, client)
  const target = client.base | 1
  const gc = client.base | 2
  const region = client.base | 3
  send(state, client, request(CORE.CreatePixmap, 24, [...u32(target), ...u32(ROOT_WINDOW), ...u16(8), ...u16(4)]))
  send(state, client, request(CORE.CreateGC, 0, [...u32(gc), ...u32(target), ...u32(0)]))
  create_region(state, client, xfixes, region, [{ x: 0, y: 0, width: 2, height: 1 }])
  send(state, client, request(xfixes, XFIXES.SetGCClipRegion, [...u32(gc), ...u32(region), ...i16(1), ...i16(1)]))
  const pixels = Array.from({ length: 8 }, () => [0x33, 0x22, 0x11, 0x00]).flat()
  send(
    state,
    client,
    request(CORE.PutImage, 2, [
      ...u32(target),
      ...u32(gc),
      ...u16(4),
      ...u16(2),
      ...i16(0),
      ...i16(0),
      0,
      24,
      0,
      0,
      ...pixels,
    ]),
  )
  const readback = await read_pixels(state, target, 8, 4)
  assert.deepEqual(at(readback, 8, 1, 1), [0x33, 0x22, 0x11, 0xff], 'the first clipped pixel is painted')
  assert.deepEqual(at(readback, 8, 2, 1), [0x33, 0x22, 0x11, 0xff], 'the second clipped pixel is painted')
  assert.deepEqual(at(readback, 8, 0, 0), [0, 0, 0, 0], 'outside the clip stays untouched')
  assert.deepEqual(at(readback, 8, 3, 1), [0, 0, 0, 0], 'past the clip stays untouched')
})

await test('SetPictureClipRegion clips RENDER fills through the picture clip values', async () => {
  const { state, client } = headless()
  const xfixes = major_of(state, client)
  const render = send(state, client, request(CORE.QueryExtension, 0, named_body('RENDER'))).bytes[9]
  const window = client.base | 0x10
  const picture = client.base | 0x11
  const region = client.base | 0x12
  send(
    state,
    client,
    request(CORE.CreateWindow, 0, [
      ...u32(window),
      ...u32(ROOT_WINDOW),
      ...i16(0),
      ...i16(0),
      ...u16(8),
      ...u16(8),
      ...u16(0),
      ...u16(1),
      ...u32(0),
      ...u32(0),
    ]),
  )
  send(state, client, request(render, 4, [...u32(picture), ...u32(window), ...u32(picture_format(32).id), ...u32(0)]))
  fill_picture(state, client, render, picture, 0xffff, 8)
  create_region(state, client, xfixes, region, [{ x: 0, y: 2, width: 8, height: 2 }])
  const clip = [...u32(picture), ...u32(region), ...i16(0), ...i16(0)]
  send(state, client, request(xfixes, XFIXES.SetPictureClipRegion, clip))
  fill_picture(state, client, render, picture, 0, 8)
  const readback = await read_pixels(state, window, 8, 8)
  assert.deepEqual(at(readback, 8, 3, 0), [0xff, 0xff, 0xff, 0xff], 'above the clip stays white')
  assert.deepEqual(at(readback, 8, 3, 2), [0, 0, 0, 0xff], 'inside the clip is filled black')
  assert.deepEqual(at(readback, 8, 3, 5), [0xff, 0xff, 0xff, 0xff], 'below the clip stays white')
})
