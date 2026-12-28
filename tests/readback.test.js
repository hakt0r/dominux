// readback — a GetImage must see the composited scene, including before the
// first client frame has ever reached the scanout.

import { assert, test } from 'test:runner'
import { compose_for_readback, readback_pending } from '../src/backend/display.js'
import { drawable_image, window_background } from '../src/server/drawables.js'
import { renderer_of } from '../src/server/render_ops.js'
import { create_state } from '../src/server/state.js'

const WIDTH = 16
const HEIGHT = 8

const headless_state = () => {
  const state = create_state({ width: WIDTH, height: HEIGHT })
  state.backend = { headless: true, display: { poll_fds: [] } }
  return state
}

const add_window = (state, id, options = {}) => {
  const record = {
    type: 'window',
    id,
    parent: state.screen.root,
    children: [],
    x: options.x ?? 0,
    y: options.y ?? 0,
    width: options.width ?? 4,
    height: options.height ?? 2,
    borderWidth: options.borderWidth ?? 0,
    depth: 24,
    class: 1,
    visual: 0x21,
    mapped: true,
    attributes: { backgroundPixel: options.backgroundPixel ?? 0, borderPixel: options.borderPixel ?? 0 },
  }
  state.resources.set(id, record)
  state.resources.get(state.screen.root).children.push(id)
  return record
}

const upload = (renderer, image, width, height, bytes) =>
  renderer.queue({ kind: 'upload', image, x: 0, y: 0, width, height, stride: width * 4, bytes })

await test('only a pending readback asks for a pre-capture compose', () => {
  const state = headless_state()
  assert.equal(readback_pending(state), false, 'an idle tick has nothing to compose for')
  state.pendingReadbacks = [{ seq: 1 }]
  assert.equal(readback_pending(state), true, 'GetImage composes the scene first')
})

await test('a capture before the first client frame shows the wallpaper and window frames', async () => {
  const state = headless_state()
  const renderer = renderer_of(state)
  const root = state.resources.get(state.screen.root)
  root.attributes.backgroundPixel = 0x00556677
  const wallpaper = { type: 'pixmap', id: 0x500010, width: 2, height: 2, depth: 24, attributes: {}, children: [] }
  state.resources.set(wallpaper.id, wallpaper)
  upload(
    renderer,
    drawable_image(state, wallpaper),
    2,
    2,
    new Uint8Array([
      0x01,
      0x02,
      0x03,
      0xff,
      0x04,
      0x05,
      0x06,
      0xff,
      0x07,
      0x08,
      0x09,
      0xff,
      0x0a,
      0x0b,
      0x0c,
      0xff,
    ]),
  )
  root.attributes.backgroundPixmap = wallpaper.id
  window_background(state, root)
  const child = add_window(state, 0x400001, {
    x: 2,
    y: 2,
    width: 4,
    height: 2,
    borderWidth: 1,
    backgroundPixel: 0x00332211,
    borderPixel: 0x00443322,
  })
  window_background(state, child)

  await compose_for_readback(state)
  await renderer.flush({ wait: true })
  const pixels = await renderer.readback(state.backend.scanoutImage, { x: 0, y: 0, width: WIDTH, height: HEIGHT })
  const at = (x, y) => [...pixels.subarray((y * WIDTH + x) * 4, (y * WIDTH + x) * 4 + 4)]
  assert.deepEqual(at(0, 0), [0x01, 0x02, 0x03, 0xff], 'the wallpaper is not a black frame')
  assert.deepEqual(at(1, 0), [0x04, 0x05, 0x06, 0xff], 'the wallpaper tiles horizontally')
  assert.deepEqual(at(0, 1), [0x07, 0x08, 0x09, 0xff], 'the wallpaper tiles vertically')
  assert.deepEqual(at(2, 2), [0x22, 0x33, 0x44, 0xff], 'the window border is part of the truth')
  assert.deepEqual(at(3, 3), [0x11, 0x22, 0x33, 0xff], 'a mapped but undrawn window shows its background')
})
