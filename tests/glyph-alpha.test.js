// glyph-alpha — depth-32 glyph coverage and mask-format compositing.

import { assert, test } from 'test:runner'
import { create_state, ROOT_WINDOW } from '../src/server/state.js'
import { install_extensions } from '../src/server/extensions.js'
import { create_client, receive, take_output } from '../src/server/connection.js'
import { drawable_image } from '../src/server/drawables.js'
import { renderer_of } from '../src/server/render_ops.js'
import { picture_format } from 'rt:x11/server/pictures.js'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { i16, named_body, request, send, setup_request, u16, u32 } from './wire.js'

const TARGET = 0x200401
const TARGET_PICTURE = 0x200402
const SECOND_TARGET = 0x200403
const SECOND_PICTURE = 0x200404
const SOURCE = 0x200405
const GLYPH_SET = 0x200406

const color = (red, green, blue, alpha = 0xffff) => [...u16(red), ...u16(green), ...u16(blue), ...u16(alpha)]

const open = () => {
  const state = create_state({ width: 4, height: 4, config: { noauth: true } })
  state.backend = { headless: true, display: { poll_fds: [] } }
  install_extensions(state)
  const client = create_client(state, 0, 'test')
  receive(state, client, setup_request())
  take_output(client)
  const render = send(state, client, request(CORE.QueryExtension, 0, named_body('RENDER'))).bytes[9]
  return { state, client, render }
}

const pixmap = (state, client, id, width, height, depth = 32) =>
  send(
    state,
    client,
    request(CORE.CreatePixmap, depth, [...u32(id), ...u32(ROOT_WINDOW), ...u16(width), ...u16(height)]),
  )

const picture = (state, client, render, id, drawable, depth) =>
  send(state, client, request(render, 4, [...u32(id), ...u32(drawable), ...u32(picture_format(depth).id), ...u32(0)]))

const solid = (state, client, render, id, rgb) =>
  send(state, client, request(render, 33, [...u32(id), ...color(...rgb)]))

const glyph_set = (state, client, render, id, depth) =>
  send(state, client, request(render, 17, [...u32(id), ...u32(picture_format(depth).id)]))

const add_glyph = (state, client, render, { id = 1, width, height, xOff = 0, bytes }) =>
  send(
    state,
    client,
    request(render, 20, [
      ...u32(GLYPH_SET),
      ...u32(1),
      ...u32(id),
      ...u16(width),
      ...u16(height),
      ...i16(0),
      ...i16(0),
      ...i16(xOff),
      ...i16(0),
      ...bytes,
    ]),
  )

const composite_glyphs = (state, client, render, { dst, src = SOURCE, maskFormat = 0, ids = [1], op = 3 }) => {
  const element = [ids.length, 0, 0, 0, ...i16(0), ...i16(0), ...ids]
  while (element.length % 4 !== 0) element.push(0)
  return send(
    state,
    client,
    request(render, 23, [
      op,
      0,
      0,
      0,
      ...u32(src),
      ...u32(dst),
      ...u32(maskFormat),
      ...u32(GLYPH_SET),
      ...i16(0),
      ...i16(0),
      ...element,
    ]),
  )
}

const pixels_of = async (state, id, width, height = 1) => {
  const renderer = renderer_of(state)
  await renderer.flush({ wait: true })
  return renderer.readback(drawable_image(state, state.resources.get(id)), { x: 0, y: 0, width, height })
}

await test('a depth-32 glyph keeps RGB-only channel coverage', async () => {
  const { state, client, render } = open()
  pixmap(state, client, TARGET, 2, 1)
  picture(state, client, render, TARGET_PICTURE, TARGET, 32)
  solid(state, client, render, SOURCE, [0xffff, 0xffff, 0xffff])
  glyph_set(state, client, render, GLYPH_SET, 32)
  assert.equal(
    add_glyph(state, client, render, {
      width: 2,
      height: 1,
      xOff: 2,
      bytes: [0, 0, 0xff, 0, 0, 0x40, 0, 0],
    }),
    null,
  )
  assert.equal(composite_glyphs(state, client, render, { dst: TARGET_PICTURE, op: 1 }), null)
  const pixels = await pixels_of(state, TARGET, 2)
  assert.equal(pixels[3], 0xff, 'the red-channel glyph pixel has full coverage')
  assert.equal(pixels[7], 0x40, 'the green-channel glyph pixel has partial coverage')
})

const overlap_alpha = async (state, client, render, dstPicture, maskFormat) => {
  assert.equal(
    composite_glyphs(state, client, render, {
      dst: dstPicture,
      maskFormat,
      ids: [1, 1],
    }),
    null,
  )
  const pixels = await pixels_of(state, state.resources.get(dstPicture).drawable, 1)
  return pixels[3]
}

const overlap_scene = () => {
  const { state, client, render } = open()
  pixmap(state, client, TARGET, 1, 1)
  pixmap(state, client, SECOND_TARGET, 1, 1)
  picture(state, client, render, TARGET_PICTURE, TARGET, 32)
  picture(state, client, render, SECOND_PICTURE, SECOND_TARGET, 32)
  solid(state, client, render, SOURCE, [0xffff, 0, 0, 0x8000])
  glyph_set(state, client, render, GLYPH_SET, 8)
  assert.equal(add_glyph(state, client, render, { width: 1, height: 1, bytes: [0xff, 0, 0, 0] }), null)
  return { state, client, render }
}

await test('maskFormat composites overlapping glyphs through one accumulated mask', async () => {
  const { state, client, render } = overlap_scene()
  const direct = await overlap_alpha(state, client, render, TARGET_PICTURE, 0)
  const masked = await overlap_alpha(state, client, render, SECOND_PICTURE, picture_format(32).id)
  assert.ok(Math.abs(direct - 0xbf) <= 3, `two direct Over glyphs reach ~75% alpha (got ${direct})`)
  assert.ok(Math.abs(masked - 0x80) <= 3, `one accumulated mask pass stays at ~50% alpha (got ${masked})`)
})
