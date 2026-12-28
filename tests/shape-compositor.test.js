// shape-compositor — bounding and clip shapes clip window content, borders and
// children, keep holes out of the occluder set and reject direct scanout.

import { assert, test } from 'test:runner'
import { renderer_of } from '../src/server/render_ops.js'
import { drawable_image } from '../src/server/drawables.js'
import { compose, compose_damage } from '../src/backend/compositor.js'
import { direct_scanout_eligible } from '../src/backend/scanout.js'
import { create_state } from '../src/server/state.js'

const headless_state = (width = 16, height = 8) => {
  const state = create_state({ width, height })
  state.backend = { headless: true, display: { poll_fds: [] } }
  state.resources.get(state.screen.root).attributes.backgroundPixel = 0x00ffffff
  return state
}

const attach_child = (state, id, width, height, { x = 0, y = 0, depth = 24, parent = null } = {}) => {
  const record = {
    type: 'window',
    id,
    width,
    height,
    depth,
    visual: 0x21,
    parent: parent?.id ?? state.screen.root,
    mapped: true,
    class: 1,
    x,
    y,
    borderWidth: 0,
    children: [],
    painted: true,
    attributes: { backgroundPixel: 0, borderPixel: 0 },
  }
  state.resources.set(id, record)
  const holder = parent ?? state.resources.get(state.screen.root)
  holder.children.push(id)
  return record
}

const set_shape = (window, kind, rects) => {
  window.shapes ??= { bounding: null, clip: null, input: null }
  window.shapes[kind] = rects
}

const upload = (renderer, image, width, height, pixel = [0x33, 0x22, 0x11]) => {
  const bytes = new Uint8Array(width * height * 4)
  for (let index = 0; index < width * height; index++) {
    bytes[index * 4] = pixel[0]
    bytes[index * 4 + 1] = pixel[1]
    bytes[index * 4 + 2] = pixel[2]
  }
  renderer.queue({ kind: 'upload', image, x: 0, y: 0, width, height, stride: width * 4, bytes })
}

const pixels_of = async (state, width, height) => {
  const renderer = renderer_of(state)
  await renderer.flush({ wait: true })
  return renderer.readback(state.backend.scanoutImage, { x: 0, y: 0, width, height })
}

const at = (pixels, width, x, y) => [...pixels.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)]

const WINDOW = [0x33, 0x22, 0x11, 0xff]
const CHILD = [0x66, 0x55, 0x44, 0xff]
const BACKDROP = [0xff, 0xff, 0xff, 0xff]

await test('a bounding shape clips window content over the backdrop', async () => {
  const state = headless_state()
  const child = attach_child(state, 0x400001, 8, 4)
  const renderer = renderer_of(state)
  upload(renderer, drawable_image(state, child), 8, 4)
  set_shape(child, 'bounding', [{ x: 2, y: 1, width: 4, height: 2 }])
  assert.equal(compose(state), true, 'composition runs')
  const pixels = await pixels_of(state, 16, 8)
  assert.deepEqual(at(pixels, 16, 0, 0), BACKDROP, 'outside the shape shows the backdrop')
  assert.deepEqual(at(pixels, 16, 1, 1), BACKDROP, 'left of the shape is a backdrop hole')
  assert.deepEqual(at(pixels, 16, 3, 2), WINDOW, 'inside the shape shows the window')
  assert.deepEqual(at(pixels, 16, 7, 3), BACKDROP, 'right of the shape is a backdrop hole')
})

await test('clip shape intersects the bounding shape', async () => {
  const state = headless_state()
  const child = attach_child(state, 0x400002, 8, 4)
  const renderer = renderer_of(state)
  upload(renderer, drawable_image(state, child), 8, 4)
  set_shape(child, 'bounding', [{ x: 0, y: 0, width: 8, height: 4 }])
  set_shape(child, 'clip', [{ x: 2, y: 0, width: 4, height: 4 }])
  assert.equal(compose(state), true, 'composition runs')
  const pixels = await pixels_of(state, 16, 8)
  assert.deepEqual(at(pixels, 16, 1, 1), BACKDROP, 'outside the clip is not drawn')
  assert.deepEqual(at(pixels, 16, 2, 1), WINDOW, 'inside both shapes is drawn')
  assert.deepEqual(at(pixels, 16, 6, 1), BACKDROP, 'past the clip is not drawn')
})

await test('a shaped window border is clipped by the shape', async () => {
  const state = headless_state()
  const child = attach_child(state, 0x400003, 4, 2, { x: 2, y: 1 })
  child.borderWidth = 1
  child.attributes.borderPixel = 0x00ff00
  const renderer = renderer_of(state)
  upload(renderer, drawable_image(state, child), 4, 2)
  set_shape(child, 'bounding', [{ x: 0, y: 0, width: 4, height: 2 }])
  assert.equal(compose(state), true, 'composition runs')
  const pixels = await pixels_of(state, 16, 8)
  assert.deepEqual(at(pixels, 16, 2, 1), BACKDROP, 'the border outside the content shape is hidden')
  assert.deepEqual(at(pixels, 16, 4, 2), WINDOW, 'content inside the shape is drawn')
})

await test('a shaped opaque window does not act as an occluder', async () => {
  const state = headless_state()
  const child = attach_child(state, 0x400004, 8, 4)
  const renderer = renderer_of(state)
  upload(renderer, drawable_image(state, child), 8, 4)
  set_shape(child, 'bounding', [{ x: 0, y: 0, width: 2, height: 2 }])
  assert.equal(compose(state), true, 'composition runs')
  const pixels = await pixels_of(state, 16, 8)
  assert.deepEqual(at(pixels, 16, 1, 1), WINDOW, 'the shape area is opaque')
  assert.deepEqual(at(pixels, 16, 6, 3), BACKDROP, 'the hole shows the backdrop, not a culled leftover')
})

await test('moving and damaging a shaped window repaints vacated holes', async () => {
  const state = headless_state()
  const child = attach_child(state, 0x400005, 4, 2)
  const renderer = renderer_of(state)
  upload(renderer, drawable_image(state, child), 4, 2)
  set_shape(child, 'bounding', [{ x: 0, y: 0, width: 2, height: 2 }])
  assert.equal(compose(state), true, 'initial composition runs')
  await pixels_of(state, 8, 4)
  child.x = 4
  assert.equal(compose_damage(state, [{ x: 0, y: 0, width: 8, height: 2 }]), true, 'damage recomposes')
  const pixels = await pixels_of(state, 8, 4)
  assert.deepEqual(at(pixels, 8, 0, 0), BACKDROP, 'the old position returns to the backdrop')
  assert.deepEqual(at(pixels, 8, 1, 1), BACKDROP, 'the old shape hole returns too')
  assert.deepEqual(at(pixels, 8, 4, 0), WINDOW, 'the moved shape is drawn at its new position')
  assert.deepEqual(at(pixels, 8, 6, 0), BACKDROP, 'the new hole stays backdrop')
})

await test('a parent shape clips its child windows', async () => {
  const state = headless_state()
  const parent = attach_child(state, 0x400006, 8, 4)
  const child = attach_child(state, 0x400007, 8, 4, { parent })
  const renderer = renderer_of(state)
  upload(renderer, drawable_image(state, parent), 8, 4, [0x11, 0x11, 0x11])
  upload(renderer, drawable_image(state, child), 8, 4, [0x66, 0x55, 0x44])
  set_shape(parent, 'bounding', [{ x: 0, y: 0, width: 4, height: 4 }])
  assert.equal(compose(state), true, 'composition runs')
  const pixels = await pixels_of(state, 16, 8)
  assert.deepEqual(at(pixels, 16, 3, 1), CHILD, 'the child draws inside the parent shape')
  assert.deepEqual(at(pixels, 16, 5, 1), BACKDROP, 'the child is clipped by the parent shape')
})

await test('direct scanout rejects shaped windows unless only input is shaped', () => {
  const state = create_state({ width: 16, height: 8 })
  state.cursorVisible = false
  state.backend = { directEnabled: true, presentDirect: () => true, cursorInHardware: false }
  const window = attach_child(state, 0x400008, 16, 8)
  const pixmap = {
    type: 'pixmap',
    id: 0x500001,
    width: 16,
    height: 8,
    depth: 24,
    bpp: 32,
    stride: 64,
    fd: 7,
    offsets: [0],
  }
  assert.equal(direct_scanout_eligible(state, window, pixmap), true, 'an unshaped fullscreen window scans out')
  set_shape(window, 'bounding', [{ x: 0, y: 0, width: 8, height: 8 }])
  assert.equal(direct_scanout_eligible(state, window, pixmap), false, 'a bounding shape must be composed')
  set_shape(window, 'bounding', null)
  set_shape(window, 'clip', [{ x: 0, y: 0, width: 8, height: 8 }])
  assert.equal(direct_scanout_eligible(state, window, pixmap), false, 'a clip shape must be composed')
  set_shape(window, 'clip', null)
  set_shape(window, 'input', [{ x: 0, y: 0, width: 8, height: 8 }])
  assert.equal(direct_scanout_eligible(state, window, pixmap), true, 'an input shape does not change pixels')
})
