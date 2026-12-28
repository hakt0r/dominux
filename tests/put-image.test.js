// put-image — a window that paints only through PutImage must reach the scanout.
//
// Qt/Konsole draws its whole surface with SHM PutImage and creates a
// background-None window, so the compositor's `painted` gate used to hide it
// completely: correct pixels in the window image, black on screen.

import { assert, test } from 'test:runner'
import { create_state, ROOT_WINDOW } from '../src/server/state.js'
import { install_extensions } from '../src/server/extensions.js'
import { create_client, receive, take_output } from '../src/server/connection.js'
import { drawable_image } from '../src/server/drawables.js'
import { renderer_of } from '../src/server/render_ops.js'
import { compose } from '../src/backend/compositor.js'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { i16, request, setup_request, u16, u32 } from './wire.js'

const WINDOW = 0x210001
const GC = 0x210002
const WIDTH = 8
const HEIGHT = 4

const open = () => {
  const state = create_state({ width: WIDTH, height: HEIGHT, config: { noauth: true } })
  state.backend = { headless: true, display: { poll_fds: [] } }
  state.cursorVisible = false
  install_extensions(state)
  const client = create_client(state, 0, 'test')
  receive(state, client, setup_request())
  take_output(client)
  return { state, client }
}

const draw = (state, client, packet) => {
  receive(state, client, packet)
  assert.equal(take_output(client), null, 'the request is accepted')
}

// x, y, width, height, border, class, visual, value-mask, value.
// CWBackPixmap is 1 and the value is None, which is how a Qt window is created.
const setup = (state, client) => {
  draw(
    state,
    client,
    request(CORE.CreateWindow, 0, [
      ...u32(WINDOW),
      ...u32(ROOT_WINDOW),
      ...u16(1),
      ...u16(1),
      ...u16(4),
      ...u16(2),
      ...u16(0),
      ...u16(1),
      ...u32(0),
      ...u32(1),
      ...u32(0),
    ]),
  )
  draw(state, client, request(CORE.MapWindow, 0, [...u32(WINDOW)]))
  draw(state, client, request(CORE.CreateGC, 0, [...u32(GC), ...u32(WINDOW), ...u32(0)]))
}

const put = (state, client, width, height, pixel) => {
  const bytes = []
  for (let index = 0; index < width * height; index++) {
    bytes.push(pixel & 0xff, (pixel >>> 8) & 0xff, (pixel >>> 16) & 0xff, 0)
  }
  draw(
    state,
    client,
    request(CORE.PutImage, 2, [
      ...u32(WINDOW),
      ...u32(GC),
      ...u16(width),
      ...u16(height),
      ...i16(0),
      ...i16(0),
      0,
      0,
      0,
      0,
      ...bytes,
    ]),
  )
}

const scanout_pixel = async (state, x, y) => {
  const renderer = renderer_of(state)
  state.cursorVisible = false
  assert.equal(compose(state), true, 'composition runs')
  await renderer.flush({ wait: true })
  const pixels = await renderer.readback(state.backend.scanoutImage, { x, y, width: 1, height: 1 })
  return [...pixels.subarray(0, 4)]
}

await test('a background-None window painted by PutImage reaches the scanout', async () => {
  const { state, client } = open()
  setup(state, client)
  const window = state.resources.get(WINDOW)
  assert.equal(window.attributes.backgroundNone, true, 'the window has no background')
  put(state, client, 2, 2, 0x00ff8000)
  assert.equal(window.painted, true, 'PutImage marks the drawable as painted')
  assert.deepEqual(
    await scanout_pixel(state, 1, 1),
    [0x00, 0x80, 0xff, 0xff],
    'client pixels replace the black backdrop',
  )
})

await test('an unpainted background-None window stays out of composition', async () => {
  const { state, client } = open()
  setup(state, client)
  const window = state.resources.get(WINDOW)
  assert.equal(window.painted, undefined, 'mapping alone does not paint')
  assert.deepEqual(await scanout_pixel(state, 1, 1), [0, 0, 0, 0xff], 'the backdrop remains visible')
  assert.equal(drawable_image(state, window).width, 4, 'the window image still exists')
})

await test('a PutImage upload into a pixmap does not mark a window painted', async () => {
  const { state, client } = open()
  setup(state, client)
  const window = state.resources.get(WINDOW)
  const pixmap = { type: 'pixmap', id: 0x210003, width: 4, height: 2, depth: 24, visual: 0x21, attributes: {} }
  state.resources.set(pixmap.id, pixmap)
  draw(
    state,
    client,
    request(CORE.PutImage, 2, [
      ...u32(pixmap.id),
      ...u32(GC),
      ...u16(2),
      ...u16(2),
      ...i16(0),
      ...i16(0),
      0,
      0,
      0,
      0,
      0x00,
      0x80,
      0xff,
      0,
      0x00,
      0x80,
      0xff,
      0,
      0x00,
      0x80,
      0xff,
      0,
      0x00,
      0x80,
      0xff,
      0,
    ]),
  )
  assert.equal(window.painted, undefined, 'a pixmap upload leaves window state alone')
})
