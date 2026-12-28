// window-visibility — a managed client is reparented before its frame is
// mapped, so map state, hit testing and drawing must all follow the ancestor
// chain rather than a snapshot taken at map time.

import { assert, test } from 'test:runner'
import { MAP_STATE } from 'rt:x11/server/protocol/opcodes.js'
import { create_state, ROOT_WINDOW } from '../src/server/state.js'
import { child_at, create_window, is_viewable, map_one, map_state, reparent, unmap_one } from 'rt:x11/server/windows.js'
import { pointer_window } from '../src/server/input.js'
import { drawable_image } from '../src/server/drawables.js'
import { renderer_of } from '../src/server/render_ops.js'
import { compose } from '../src/backend/compositor.js'

const OWNER = { id: 1 }

const make_window = (state, id, parentId, box) =>
  create_window(state, OWNER, state.resources.get(parentId), id, {
    ...box,
    borderWidth: 0,
    depth: 0,
    windowClass: 1,
    visual: state.screen.rootVisual,
    attributes: {},
  })

const at = (state, x, y) => {
  state.input.pointer.x = x
  state.input.pointer.y = y
}

const client_bytes = (width, height) => {
  const bytes = new Uint8Array(width * height * 4)
  for (let index = 0; index < width * height; index++) {
    bytes[index * 4] = 0x33
    bytes[index * 4 + 1] = 0x22
    bytes[index * 4 + 2] = 0x11
    bytes[index * 4 + 3] = 0xff
  }
  return bytes
}

await test('a client mapped before its frame is still hit after the frame maps', () => {
  const state = create_state()
  const frame = make_window(state, 0x400001, ROOT_WINDOW, { x: 0, y: 0, width: 1280, height: 48 })
  const bar = make_window(state, 0x400002, ROOT_WINDOW, { x: 0, y: 0, width: 1280, height: 48 })
  reparent(state, bar, frame, 0, 0)
  map_one(state, bar)
  map_one(state, frame)
  at(state, 500, 12)
  assert.equal(map_state(state, bar), MAP_STATE.Viewable, 'the ancestor is mapped now')
  assert.equal(is_viewable(state, bar), true, 'the bar is viewable')
  assert.equal(pointer_window(state).id, bar.id, 'the click finds the reparented client')
})

await test('an unmapped ancestor hides descendants from input and map state', () => {
  const state = create_state()
  const frame = make_window(state, 0x400001, ROOT_WINDOW, { x: 0, y: 0, width: 1280, height: 48 })
  const bar = make_window(state, 0x400002, 0x400001, { x: 0, y: 0, width: 1280, height: 48 })
  map_one(state, frame)
  map_one(state, bar)
  at(state, 500, 12)
  assert.equal(pointer_window(state).id, bar.id, 'the bar is hit while its ancestor is mapped')
  unmap_one(state, frame)
  assert.equal(is_viewable(state, bar), false, 'the bar is no longer viewable')
  assert.equal(map_state(state, bar), MAP_STATE.Unviewable, 'mapped but hidden by its ancestor')
  assert.equal(map_state(state, frame), MAP_STATE.Unmapped, 'the ancestor itself is unmapped')
  assert.equal(child_at(state, state.resources.get(ROOT_WINDOW), 500, 12), 0, 'the frame is skipped')
  assert.equal(pointer_window(state).id, ROOT_WINDOW, 'the pointer falls through to the root')
})

await test('an unmapped ancestor stops descendants from being drawn', async () => {
  const state = create_state({ width: 8, height: 4 })
  state.backend = { headless: true, display: { poll_fds: [] } }
  state.resources.get(ROOT_WINDOW).attributes.backgroundPixel = 0x00ffffff
  const frame = make_window(state, 0x400001, ROOT_WINDOW, { x: 0, y: 0, width: 8, height: 4 })
  const bar = make_window(state, 0x400002, 0x400001, { x: 0, y: 0, width: 8, height: 4 })
  bar.painted = true
  map_one(state, frame)
  map_one(state, bar)
  const renderer = renderer_of(state)
  renderer.queue({
    kind: 'upload',
    image: drawable_image(state, bar),
    x: 0,
    y: 0,
    width: 8,
    height: 4,
    stride: 32,
    bytes: client_bytes(8, 4),
  })
  assert.equal(compose(state), true, 'the child is composited')
  await renderer.flush({ wait: true })
  const visible = await renderer.readback(state.backend.scanoutImage, { x: 0, y: 0, width: 8, height: 4 })
  assert.deepEqual([...visible.subarray(0, 4)], [0x33, 0x22, 0x11, 0xff], 'the client pixels reach the scanout')
  unmap_one(state, frame)
  assert.equal(compose(state), true, 'the compositor runs without the frame')
  await renderer.flush({ wait: true })
  const hidden = await renderer.readback(state.backend.scanoutImage, { x: 0, y: 0, width: 8, height: 4 })
  assert.deepEqual([...hidden.subarray(0, 4)], [0xff, 0xff, 0xff, 0xff], 'only the wallpaper remains')
})
