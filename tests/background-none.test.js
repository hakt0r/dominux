// background-none — a window without a background must not flash white when it maps.

import { assert, test } from 'test:runner'
import { compose } from '../src/backend/compositor.js'
import { drawable_image, window_background } from '../src/server/drawables.js'
import { renderer_of } from '../src/server/render_ops.js'
import { create_state } from '../src/server/state.js'
import { default_attributes } from 'rt:x11/server/windows.js'

const headless_state = () => {
  const state = create_state({ width: 8, height: 4 })
  state.backend = { headless: true, display: { poll_fds: [] } }
  return state
}

const attach = (state, id, attributes) => {
  const record = {
    type: 'window',
    id,
    width: 4,
    height: 2,
    depth: 24,
    visual: 0x21,
    parent: state.screen.root,
    mapped: true,
    class: 1,
    x: 2,
    y: 1,
    borderWidth: 0,
    children: [],
    attributes,
  }
  state.resources.set(id, record)
  state.resources.get(state.screen.root).children.push(id)
  return record
}

const composed_pixel = async (state, x, y) => {
  const renderer = renderer_of(state)
  assert.equal(compose(state), true, 'composition runs')
  await renderer.flush({ wait: true })
  const pixels = await renderer.readback(state.backend.scanoutImage, { x, y, width: 1, height: 1 })
  return [...pixels.subarray(0, 4)]
}

await test('a window without an explicit background defaults to black, not white', () => {
  const attributes = default_attributes()
  assert.equal(attributes.backgroundNone, true, 'the X default is background None')
  assert.equal(attributes.backgroundPixel, 0x000000, 'the default pixel is black')
  assert.equal(
    default_attributes({ backgroundPixel: 0x00123456 }).backgroundPixel,
    0x00123456,
    'an explicit parent pixel is inherited',
  )
})

await test('a background-None window is not filled when it maps', async () => {
  const state = headless_state()
  const root = state.resources.get(state.screen.root)
  root.attributes.backgroundPixel = 0x00ffffff
  const child = attach(state, 0x430001, { backgroundPixel: 0x00ffffff, backgroundNone: true, borderPixel: 0 })
  const renderer = renderer_of(state)
  const image = drawable_image(state, child)
  window_background(state, child)
  const fills = renderer.ops.filter((op) => op.kind === 'fill' && op.target === image)
  assert.equal(fills.length, 0, 'the window image keeps its undefined contents')
  assert.deepEqual(
    await composed_pixel(state, 3, 2),
    [255, 255, 255, 0xff],
    'an unpainted window leaves the backdrop visible',
  )
})

await test('an explicit background pixel still fills the window', async () => {
  const state = headless_state()
  const child = attach(state, 0x430002, { backgroundPixel: 0x00112233, backgroundNone: false, borderPixel: 0 })
  window_background(state, child)
  assert.deepEqual(await composed_pixel(state, 3, 2), [0x33, 0x22, 0x11, 0xff], 'the client pixel paints the window')
})

await test('a container covered by its mapped child is not painted', async () => {
  const state = headless_state()
  const root = state.resources.get(state.screen.root)
  root.attributes.backgroundPixel = 0x00ffffff
  const frame = attach(state, 0x430005, { backgroundPixel: 0x00000000, backgroundNone: false, borderPixel: 0 })
  frame.width = 4
  frame.height = 2
  frame.x = 0
  frame.y = 0
  const client = attach(state, 0x430006, { backgroundPixel: 0x00000000, backgroundNone: true, borderPixel: 0 })
  client.x = 0
  client.y = 0
  client.width = 4
  client.height = 2
  client.parent = frame.id
  frame.children.push(client.id)
  window_background(state, frame)
  assert.deepEqual(
    await composed_pixel(state, 1, 1),
    [255, 255, 255, 0xff],
    'the covered container does not flash its colour',
  )
})

await test('a reparent keeps the pixels the client already drew', async () => {
  const state = headless_state()
  const child = attach(state, 0x430003, { backgroundPixel: 0x00112233, backgroundNone: false, borderPixel: 0 })
  window_background(state, child)
  const parent = attach(state, 0x430004, { backgroundPixel: 0x000000, backgroundNone: false, borderPixel: 0 })
  parent.x = 0
  parent.y = 0
  parent.mapped = false
  child.parent = parent.id
  window_background(state, child)
  assert.deepEqual(
    await composed_pixel(state, 3, 2),
    [0x33, 0x22, 0x11, 0xff],
    'the reparent does not erase client pixels',
  )
})
