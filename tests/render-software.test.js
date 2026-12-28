// render-software — the CPU renderer that backs headless screens.

import { assert, test } from 'test:runner'
import { fill, mask, renderer_of } from '../src/server/render_ops.js'
import { compose } from '../src/backend/compositor.js'
import { create_state } from '../src/server/state.js'

const headless_state = () => {
  const state = create_state({ width: 16, height: 8 })
  state.backend = { headless: true, display: { poll_fds: [] } }
  return state
}

const record_for = (state, id, width, height) => {
  const record = { type: 'window', id, width, height, depth: 24, visual: 0x21, attributes: {} }
  state.resources.set(id, record)
  return record
}

await test('headless state installs a software renderer with a scanout', () => {
  const state = headless_state()
  const renderer = renderer_of(state)
  assert.ok(renderer !== null, 'the headless backend gains a renderer')
  assert.ok(state.backend.scanoutImage !== null, 'the scanout image is created')
  assert.equal(
    state.resources.get(state.screen.root).image,
    state.backend.scanoutImage,
    'the root drawable is the scanout',
  )
})

await test('a solid fill lands in the target image as BGRA', async () => {
  const state = headless_state()
  const record = record_for(state, 0x400001, 4, 2)
  fill(state, record, { x: 0, y: 0, width: 4, height: 2 }, 0x00112233, 'src')
  const renderer = renderer_of(state)
  const pixels = await renderer.readback(record.image, { x: 0, y: 0, width: 4, height: 2 })
  assert.equal(pixels.length, 4 * 2 * 4, 'readback is 32 bits per pixel')
  assert.deepEqual([...pixels.subarray(0, 4)], [0x33, 0x22, 0x11, 0xff], 'pixel is blue, green, red, opaque')
})

await test('a clip limits the fill to its rectangle', async () => {
  const state = headless_state()
  const record = record_for(state, 0x400002, 4, 2)
  fill(state, record, { x: 0, y: 0, width: 4, height: 2 }, 0x00ff0000, 'src', { x: 1, y: 0, width: 2, height: 1 })
  const renderer = renderer_of(state)
  const pixels = await renderer.readback(record.image, { x: 0, y: 0, width: 4, height: 2 })
  assert.deepEqual([...pixels.subarray(0, 4)], [0, 0, 0, 0], 'outside the clip stays transparent')
  assert.deepEqual([...pixels.subarray(4, 8)], [0, 0, 0xff, 0xff], 'inside the clip is red')
})

await test('an uploaded mask paints the source colour through coverage', async () => {
  const state = headless_state()
  const record = record_for(state, 0x400003, 2, 1)
  const renderer = renderer_of(state)
  const cover = renderer.image(2, 1, 9)
  renderer.queue({
    kind: 'upload',
    image: cover,
    x: 0,
    y: 0,
    width: 2,
    height: 1,
    stride: 2,
    bytes: new Uint8Array([0xff, 0x80]),
  })
  const coverPixels = await renderer.readback(cover, { x: 0, y: 0, width: 2, height: 1 })
  assert.deepEqual([...coverPixels], [0xff, 0xff, 0xff, 0xff, 0x80, 0x80, 0x80, 0x80], 'upload expands A8 coverage')
  mask(
    state,
    record,
    cover,
    { x: 0, y: 0, width: 2, height: 1 },
    { x: 0, y: 0, width: 2, height: 1 },
    0x00ffffff,
    'over',
  )
  const pixels = await renderer.readback(record.image, { x: 0, y: 0, width: 2, height: 1 })
  assert.deepEqual([...pixels.subarray(0, 4)], [0xff, 0xff, 0xff, 0xff], 'full coverage paints white')
  assert.deepEqual([...pixels.subarray(4, 8)], [0x80, 0x80, 0x80, 0x80], 'half coverage keeps half the colour')
})

await test('compositing a child window copies it onto the scanout', async () => {
  const state = headless_state()
  const child = record_for(state, 0x400004, 4, 2)
  child.parent = state.screen.root
  child.mapped = true
  child.class = 1
  child.x = 0
  child.y = 0
  child.borderWidth = 0
  child.attributes = { backgroundPixel: 0, borderPixel: 0 }
  child.children = []
  state.resources.get(state.screen.root).children.push(child.id)
  fill(state, child, { x: 0, y: 0, width: 4, height: 2 }, 0x0000ff00, 'src')
  const renderer = renderer_of(state)
  assert.equal(compose(state), true, 'compose accepts the software backend')
  await renderer.flush({ wait: true })
  const pixels = await renderer.readback(state.backend.scanoutImage, { x: 0, y: 0, width: 4, height: 2 })
  assert.deepEqual([...pixels.subarray(0, 4)], [0, 0xff, 0, 0xff], 'the child window is composited onto the scanout')
})
