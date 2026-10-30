// compositor — window content reaching the scanout, including XRGB alpha handling.

import { test, assert } from 'test:runner'
import { renderer_of, copy } from '../src/server/render_ops.js'
import { drawable_image } from '../src/server/drawables.js'
import { compose } from '../src/backend/compositor.js'
import { create_state } from '../src/server/state.js'

const headless_state = () => {
  const state = create_state({ width: 16, height: 8 })
  state.backend = { headless: true, display: { poll_fds: [] } }
  return state
}

const attach_child = (state, id, width, height, { x = 0, y = 0, depth = 24 } = {}) => {
  const record = {
    type: 'window', id, width, height, depth, visual: 0x21,
    parent: state.screen.root, mapped: true, class: 1, x, y,
    borderWidth: 0, children: [],
    attributes: { backgroundPixel: 0, borderPixel: 0 },
  }
  state.resources.set(id, record)
  state.resources.get(state.screen.root).children.push(id)
  return record
}

const client_bytes = (width, height) => {
  const bytes = new Uint8Array(width * height * 4)
  for (let index = 0; index < width * height; index++) {
    bytes[index * 4] = 0x33
    bytes[index * 4 + 1] = 0x22
    bytes[index * 4 + 2] = 0x11
  }
  return bytes
}

const upload = (renderer, image, width, height) =>
  renderer.queue({
    kind: 'upload', image, x: 0, y: 0, width, height, stride: width * 4,
    bytes: client_bytes(width, height),
  })

const scanout = async (state, renderer, width, height) =>
  renderer.readback(state.backend.scanoutImage, { x: 0, y: 0, width, height })

await test('a depth-24 window replaces the backdrop despite a zero alpha byte', async () => {
  const state = headless_state()
  state.resources.get(state.screen.root).attributes.backgroundPixel = 0x00ffffff
  const child = attach_child(state, 0x400001, 4, 2)
  const renderer = renderer_of(state)
  upload(renderer, drawable_image(state, child), 4, 2)
  assert.equal(compose(state), true, 'compose accepts the software backend')
  await renderer.flush({ wait: true })
  const pixels = await scanout(state, renderer, 4, 2)
  assert.deepEqual([...pixels.subarray(0, 4)], [0x33, 0x22, 0x11, 0xff], 'XRGB content replaces the white backdrop')
})

await test('only depth-32 drawables keep their alpha channel', () => {
  const state = headless_state()
  const xrgb = attach_child(state, 0x400002, 4, 2)
  const argb = attach_child(state, 0x400004, 4, 2, { depth: 32 })
  assert.equal(drawable_image(state, xrgb).opaque, true, 'depth 24 has no alpha channel')
  assert.equal(drawable_image(state, argb).opaque, false, 'depth 32 keeps alpha')
})

await test('a child window is clipped to the parent screen bounds', async () => {
  const state = headless_state()
  const child = attach_child(state, 0x400003, 8, 4, { x: 12 })
  const renderer = renderer_of(state)
  upload(renderer, drawable_image(state, child), 8, 4)
  assert.equal(compose(state), true, 'compose accepts the software backend')
  await renderer.flush({ wait: true })
  const pixels = await scanout(state, renderer, 16, 1)
  assert.deepEqual([...pixels.subarray(44, 48)], [0, 0, 0, 0xff], 'the column before the window stays background')
  assert.deepEqual([...pixels.subarray(48, 52)], [0x33, 0x22, 0x11, 0xff], 'the visible column is composited')
})

await test('a window border is drawn on all four edges', async () => {
  const state = headless_state()
  const child = attach_child(state, 0x400005, 8, 4)
  child.borderWidth = 2
  child.attributes.borderPixel = 0x00ff00
  const renderer = renderer_of(state)
  upload(renderer, drawable_image(state, child), 8, 4)
  assert.equal(compose(state), true, 'compose accepts the software backend')
  await renderer.flush({ wait: true })
  const pixels = await scanout(state, renderer, 12, 8)
  const at = (x, y) => [...pixels.subarray((y * 12 + x) * 4, (y * 12 + x) * 4 + 4)]
  assert.deepEqual(at(0, 0), [0, 0xff, 0, 0xff], 'top-left border')
  assert.deepEqual(at(11, 0), [0, 0xff, 0, 0xff], 'top-right border')
  assert.deepEqual(at(0, 7), [0, 0xff, 0, 0xff], 'bottom-left border')
  assert.deepEqual(at(11, 7), [0, 0xff, 0, 0xff], 'bottom-right border')
  assert.deepEqual(at(5, 3), [0x33, 0x22, 0x11, 0xff], 'client content stays inside the border')
})

await test('copy forwards raw pixels instead of blending the alpha channel', async () => {
  const state = headless_state()
  state.resources.get(state.screen.root).attributes.backgroundPixel = 0x00ffffff
  const pixmap = { type: 'pixmap', id: 0x500001, width: 2, height: 1, depth: 24, attributes: {}, children: [] }
  state.resources.set(pixmap.id, pixmap)
  const renderer = renderer_of(state)
  upload(renderer, drawable_image(state, pixmap), 2, 1)
  const root = state.resources.get(state.screen.root)
  const box = { x: 0, y: 0, width: 2, height: 1 }
  assert.equal(compose(state), true, 'compose clears the scanout to the root background')
  await renderer.flush({ wait: true })
  copy(state, root, pixmap, box, box)
  await renderer.flush({ wait: true })
  const pixels = await scanout(state, renderer, 2, 1)
  assert.deepEqual([...pixels.subarray(0, 4)], [0x33, 0x22, 0x11, 0xff], 'copy ignores source alpha')
})
