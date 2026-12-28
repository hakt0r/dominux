// render-clip fixture — drive the real RENDER handlers against a headless
// screen, so clip semantics are proven by pixels rather than by records.

import { ROOT_WINDOW } from '../../src/server/state.js'
import { picture_format } from 'rt:x11/server/pictures.js'
import { drawable_image } from '../../src/server/drawables.js'
import { renderer_of } from '../../src/server/render_ops.js'
import { CP } from 'rt:x11/server/protocol/render.js'
import { CORE, GC } from 'rt:x11/server/protocol/opcodes.js'
import { i16, named_body, open_client, request, send, u16, u32 } from '../wire.js'

export const SIZE = 8
export const WINDOW_ID = 0x300020
export const PICTURE_ID = 0x300021
export const MASK_ID = 0x300022
export const GC_ID = 0x300023
export const SOURCE_ID = 0x300024

export const WHITE = [0xffff, 0xffff, 0xffff]
export const BLACK = [0, 0, 0]
export const RED = [0xffff, 0, 0]

export const headless = () => {
  const opened = open_client()
  opened.state.backend = { headless: true, display: { poll_fds: [] } }
  return opened
}

export const render_of = (state, client) => {
  const reply = send(state, client, request(CORE.QueryExtension, 0, named_body('RENDER'))).bytes
  return reply[9]
}

const create_window = (state, client) =>
  send(
    state,
    client,
    request(CORE.CreateWindow, 0, [
      ...u32(WINDOW_ID),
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

export const create_picture = (state, client, render) =>
  send(
    state,
    client,
    request(render, 4, [
      ...u32(PICTURE_ID),
      ...u32(WINDOW_ID),
      ...u32(picture_format(32).id),
      ...u32(0),
    ]),
  )

export const setup = () => {
  const opened = headless()
  const render = render_of(opened.state, opened.client)
  create_window(opened.state, opened.client)
  create_picture(opened.state, opened.client, render)
  return { ...opened, render }
}

export const create_mask = (state, client) => {
  send(state, client, request(CORE.CreatePixmap, 1, [...u32(MASK_ID), ...u32(ROOT_WINDOW), ...u16(SIZE), ...u16(SIZE)]))
  send(state, client, request(CORE.CreateGC, 0, [...u32(GC_ID), ...u32(MASK_ID), ...u32(0)]))
}

export const set_mask_rect = (state, client, on, rect) => {
  send(state, client, request(CORE.ChangeGC, 0, [...u32(GC_ID), ...u32(GC.Foreground), ...u32(on ? 1 : 0)]))
  send(
    state,
    client,
    request(CORE.PolyFillRectangle, 0, [
      ...u32(MASK_ID),
      ...u32(GC_ID),
      ...i16(rect.x),
      ...i16(rect.y),
      ...u16(rect.width),
      ...u16(rect.height),
    ]),
  )
}

const color = (rgb) => [...u16(rgb[0]), ...u16(rgb[1]), ...u16(rgb[2]), ...u16(0xffff)]

export const fill = (state, client, render, rgb, rect = { x: 0, y: 0, width: SIZE, height: SIZE }) =>
  send(
    state,
    client,
    request(render, 26, [
      1,
      0,
      0,
      0,
      ...u32(PICTURE_ID),
      ...color(rgb),
      ...i16(rect.x),
      ...i16(rect.y),
      ...u16(rect.width),
      ...u16(rect.height),
    ]),
  )

export const clip_rectangles = (state, client, render, rectangles, origin = { x: 0, y: 0 }) =>
  send(
    state,
    client,
    request(render, 6, [
      ...u32(PICTURE_ID),
      ...i16(origin.x),
      ...i16(origin.y),
      ...rectangles.flatMap((rect) => [...i16(rect.x), ...i16(rect.y), ...u16(rect.width), ...u16(rect.height)]),
    ]),
  )

export const clip_everything_away = (state, client, render) => clip_rectangles(state, client, render, [])

export const change_mask = (state, client, render, id) =>
  send(state, client, request(render, 5, [...u32(PICTURE_ID), ...u32(CP.ClipMask), ...u32(id)]))

export const change_origin = (state, client, render, origin) =>
  send(
    state,
    client,
    request(render, 5, [
      ...u32(PICTURE_ID),
      ...u32(CP.ClipXOrigin | CP.ClipYOrigin),
      ...i16(origin.x),
      0,
      0,
      ...i16(origin.y),
      0,
      0,
    ]),
  )

export const change_repeat = (state, client, render) =>
  send(state, client, request(render, 5, [...u32(PICTURE_ID), ...u32(CP.Repeat), ...u32(1)]))

export const solid = (state, client, render, rgb) =>
  send(state, client, request(render, 33, [...u32(SOURCE_ID), ...color(rgb)]))

export const composite = (state, client, render, op, src, srcX = 0, srcY = 0) =>
  send(
    state,
    client,
    request(render, 8, [
      op,
      0,
      0,
      0,
      ...u32(src),
      ...u32(0),
      ...u32(PICTURE_ID),
      ...i16(srcX),
      ...i16(srcY),
      ...i16(0),
      ...i16(0),
      ...i16(0),
      ...i16(0),
      ...u16(SIZE),
      ...u16(SIZE),
    ]),
  )

export const pixels_of = async (state) => {
  const renderer = renderer_of(state)
  await renderer.flush({ wait: true })
  const record = state.resources.get(WINDOW_ID)
  return renderer.readback(drawable_image(state, record), { x: 0, y: 0, width: SIZE, height: SIZE })
}

export const at = (pixels, x, y) => [...pixels.subarray((y * SIZE + x) * 4, (y * SIZE + x) * 4 + 4)]

export const opaque = (rgb) => [...rgb.map((channel) => channel >> 8).reverse(), 0xff]
