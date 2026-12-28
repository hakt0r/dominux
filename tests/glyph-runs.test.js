// glyph-runs — CompositeGlyphs element framing: full 8-bit counts and the
// 0xff glyph-set switch, exactly as libXrender encodes them.

import { assert, test } from 'test:runner'
import { create_state, ROOT_WINDOW } from '../src/server/state.js'
import { install_extensions } from '../src/server/extensions.js'
import { create_client, receive, take_output } from '../src/server/connection.js'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { RENDER_ERROR } from 'rt:x11/server/protocol/render.js'
import { picture_format } from 'rt:x11/server/pictures.js'
import { i16, named_body, request, send, setup_request, u16, u32 } from './wire.js'

const WIDTH = 200
const WINDOW = 0x200010
const SRC = 0x200011
const DST = 0x200012
const FIRST_SET = 0x200013
const SECOND_SET = 0x200014

const open = () => {
  const state = create_state({ width: WIDTH, height: 8, config: { noauth: true } })
  state.backend = { headless: true, display: { poll_fds: [] } }
  install_extensions(state)
  const client = create_client(state, 0, 'test')
  receive(state, client, setup_request())
  take_output(client)
  return { state, client }
}

const extension_major = (state, client, name) => {
  const reply = send(state, client, request(CORE.QueryExtension, 0, named_body(name))).bytes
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
      ...u16(WIDTH),
      ...u16(8),
      ...u16(0),
      ...u16(1),
      ...u32(0),
      ...u32(0),
    ]),
  )

const create_picture = (state, client, render, id) =>
  send(state, client, request(render, 4, [...u32(id), ...u32(WINDOW), ...u32(picture_format(24).id), ...u32(0)]))

const glyph_rows = (width, height, coverage) =>
  new Array(height * ((width + 3) & ~3)).fill(0).map((_, index) => (index < width ? coverage : 0))

const create_glyph_set = (state, client, render, id, width, coverage) => {
  send(state, client, request(render, 17, [...u32(id), ...u32(picture_format(8).id)]))
  send(
    state,
    client,
    request(render, 20, [
      ...u32(id),
      ...u32(1),
      ...u32(1),
      ...u16(width),
      ...u16(1),
      ...i16(0),
      ...i16(0),
      ...i16(width),
      ...i16(0),
      ...glyph_rows(width, 1, coverage),
    ]),
  )
}

const glyph_element = (ids) => {
  const bytes = [ids.length, 0, 0, 0, ...i16(0), ...i16(0), ...ids]
  while (bytes.length % 4 !== 0) bytes.push(0)
  return bytes
}

const switch_element = (glyphset) => [0xff, 0, 0, 0, ...i16(0), ...i16(0), ...u32(glyphset)]

const composite_glyphs = (state, client, render, elements, glyphset = FIRST_SET) =>
  send(
    state,
    client,
    request(render, 23, [
      3,
      0,
      0,
      0,
      ...u32(SRC),
      ...u32(DST),
      ...u32(0),
      ...u32(glyphset),
      ...i16(0),
      ...i16(0),
      ...elements.flat(),
    ]),
  )

const last_damage = (state) => state.pendingDamage.at(-1)

const drawable = (use_two_sets) => {
  const { state, client } = open()
  const render = extension_major(state, client, 'RENDER')
  create_window(state, client)
  create_picture(state, client, render, SRC)
  create_picture(state, client, render, DST)
  create_glyph_set(state, client, render, FIRST_SET, 1, 0xff)
  if (use_two_sets) create_glyph_set(state, client, render, SECOND_SET, 2, 0x80)
  return { state, client, render }
}

await test('a 0xff element switches glyph sets instead of reading 127 glyphs', () => {
  const { state, client, render } = drawable(true)

  const output = composite_glyphs(state, client, render, [switch_element(SECOND_SET), glyph_element([1])])

  assert.equal(output, null, 'the request is accepted')
  assert.equal(last_damage(state).width, 2, 'the switched-in glyph of width 2 is drawn')
})

await test('an element count above 127 keeps every glyph', () => {
  const { state, client, render } = drawable(false)

  const output = composite_glyphs(state, client, render, [glyph_element(new Array(130).fill(1))])

  assert.equal(output, null, 'the request is accepted')
  assert.equal(last_damage(state).width, 130, 'all 130 advances are drawn')
})

await test('a missing glyph set reports the RENDER error code, not BadRequest', () => {
  const { state, client, render } = drawable(false)

  const output = composite_glyphs(state, client, render, [glyph_element([1])], 0x2000ff)

  assert.ok(output !== null, 'an error packet is returned')
  assert.equal(output.bytes[1], RENDER_ERROR.BadGlyphSet, 'the wire code is firstError + BadGlyphSet')
  assert.equal(output.bytes[8] | (output.bytes[9] << 8), 23, 'the failing minor is CompositeGlyphs8')
  assert.equal(output.bytes[10], render, 'the failing major is RENDER')
})
