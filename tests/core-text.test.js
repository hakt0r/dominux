// core text — ImageText and PolyText position every glyph on an 8-pixel pen.

import { assert, test } from 'test:runner'
import { create_state, ROOT_WINDOW } from '../src/server/state.js'
import { install_extensions } from '../src/server/extensions.js'
import { create_client, receive, take_output } from '../src/server/connection.js'
import { drawable_image } from '../src/server/drawables.js'
import { renderer_of } from '../src/server/render_ops.js'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { request, setup_request, u16, u32 } from './wire.js'

const WINDOW = 0x200001
const GC = 0x200002
const FONT = 0x200003

const open = () => {
  const state = create_state({ width: 64, height: 64, config: { noauth: true } })
  state.backend = { headless: true, display: { poll_fds: [] } }
  install_extensions(state)
  const client = create_client(state, 0, 'test')
  receive(state, client, setup_request())
  take_output(client)
  return { state, client }
}

const draw = (state, client, packet) => {
  receive(state, client, packet)
  const output = take_output(client)
  assert.equal(output, null, 'the request is accepted')
}

const setup = (state, client) => {
  draw(
    state,
    client,
    request(CORE.CreateWindow, 0, [
      ...u32(WINDOW),
      ...u32(ROOT_WINDOW),
      ...u16(0),
      ...u16(0),
      ...u16(32),
      ...u16(16),
      ...u16(0),
      ...u16(1),
      ...u32(0),
      ...u32(2),
      ...u32(0x00ffffff),
    ]),
  )
  draw(
    state,
    client,
    request(CORE.OpenFont, 0, [...u32(FONT), ...u16(4), ...u16(0), 0x66, 0x69, 0x78, 0x65, 0, 0, 0, 0]),
  )
  draw(state, client, request(CORE.CreateGC, 0, [...u32(GC), ...u32(WINDOW), ...u32(12), ...u32(0), ...u32(0x00ff00)]))
}

const readback = async (state) => {
  const window = state.resources.get(WINDOW)
  const renderer = renderer_of(state)
  await renderer.flush({ wait: true })
  return renderer.readback(drawable_image(state, window), { x: 0, y: 0, width: 32, height: 16 })
}

const columns = (pixels, y) =>
  Array.from({ length: 32 }, (_, x) => (pixels[(y * 32 + x) * 4 + 1] < 128 ? x : -1)).filter((x) => x >= 0)

await test('ImageText8 takes the string length from the request data byte', async () => {
  const { state, client } = open()
  setup(state, client)
  draw(
    state,
    client,
    request(CORE.ImageText8, 3, [
      ...u32(WINDOW),
      ...u32(GC),
      ...u16(2),
      ...u16(11),
      0x41,
      0x42,
      0x43,
      0,
    ]),
  )
  const pixels = await readback(state)
  assert.deepEqual(
    columns(pixels, 0),
    [6, 7, 12, 13, 14, 15, 16, 17, 20, 21, 22, 23],
    'A, B and C occupy consecutive 8px cells',
  )
})

await test('PolyText8 advances by item delta and glyph width', async () => {
  const { state, client } = open()
  setup(state, client)
  draw(
    state,
    client,
    request(CORE.PolyText8, 0, [
      ...u32(WINDOW),
      ...u32(GC),
      ...u16(2),
      ...u16(11),
      2,
      0,
      0x41,
      0x42,
      0,
    ]),
  )
  const pixels = await readback(state)
  assert.deepEqual(columns(pixels, 0), [6, 7, 12, 13, 14, 15, 16, 17], 'A and B sit side by side')
})

await test('PolyText16 reads Char2b high byte first', async () => {
  const { state, client } = open()
  setup(state, client)
  draw(
    state,
    client,
    request(CORE.PolyText16, 0, [
      ...u32(WINDOW),
      ...u32(GC),
      ...u16(2),
      ...u16(11),
      2,
      0,
      0x00,
      0x41,
      0x00,
      0x42,
    ]),
  )
  const pixels = await readback(state)
  assert.deepEqual(columns(pixels, 0), [6, 7, 12, 13, 14, 15, 16, 17], 'A and B decode as ASCII')
})

await test('ImageText16 fills the GC background before the glyphs', async () => {
  const { state, client } = open()
  setup(state, client)
  draw(
    state,
    client,
    request(CORE.ImageText16, 2, [
      ...u32(WINDOW),
      ...u32(GC),
      ...u16(2),
      ...u16(11),
      0x00,
      0x41,
      0x00,
      0x42,
    ]),
  )
  const pixels = await readback(state)
  assert.ok(
    pixels[(11 * 32 + 9) * 4 + 1] > 128 && pixels[(11 * 32 + 9) * 4 + 2] < 128,
    'the cell run is painted with the background',
  )
})
