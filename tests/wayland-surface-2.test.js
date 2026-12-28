// wayland-surface — the pure decisions that map a wl_surface onto an X window.

import { assert, test } from 'test:runner'
import { get_property } from 'rt:x11/server/properties.js'
import { stored_shape } from 'rt:x11/server/shapes.js'
import { renderer_of } from '../src/server/render_ops.js'
import { EVENT_TYPES } from '../src/wayland/events.js'
import { create_surface_mapper } from '../src/wayland/surface.js'
import {
  headless_map,
  new_state,
  open_surface,
  recorder,
  refused_fd,
  setup,
  setup_with,
} from './wayland-surface-helpers.js'

await test('reusing a surface role resets stale closure and decoration flags', async () => {
  const { state, calls, mapper } = setup()
  const entry = await open_surface(mapper, 7)
  await mapper.handle({ type: EVENT_TYPES.TOPLEVEL, a: 7, text: 'first' })
  await mapper.sync(state)
  assert.equal(calls.decoration.length, 1)
  entry.closed = true
  await mapper.handle({ type: EVENT_TYPES.TOPLEVEL, a: 7, text: 'second' })
  assert.equal(entry.closed, false, 'the new role is live again')
  assert.equal(entry.decorated, false, 'decoration is re-applied for the new role')
  await mapper.sync(state)
  assert.equal(calls.decoration.length, 2)
  assert.equal(calls.configure.length, 2, 'the new role is configured again')
})

await test('a non-zero attach offset places the buffer relative to the surface origin', async () => {
  const state = new_state(800, 600)
  const { calls, commands } = recorder()
  state.backend = { headless: true }
  commands.buffer_fd = refused_fd(calls)
  const mapper = create_surface_mapper(state, commands)
  await open_surface(mapper, 7)
  await mapper.handle({ type: EVENT_TYPES.TOPLEVEL, a: 7, text: '' })
  await mapper.sync(state)
  await mapper.handle({ type: EVENT_TYPES.COMMIT, a: 7, b: 5, width: 20, height: 10, stride: 80, c: 10, d: 5 })
  const image = renderer_of(state).ops.filter((op) => op.kind === 'image').at(-1)
  assert.ok(image !== undefined, 'the offset buffer was painted')
  assert.deepEqual({ x: image.dst.x, y: image.dst.y }, { x: 10, y: 5 })
})

await test('a mapped toplevel is decorated server-side at the session scale', async () => {
  const { state, calls, mapper } = setup()
  state.config.dpi = 144
  await open_surface(mapper)
  await mapper.handle({ type: EVENT_TYPES.TOPLEVEL, a: 7, text: '' })
  await mapper.sync(state)
  assert.deepEqual(calls.decoration, [[7, 1]], 'the WM draws the frame')
  assert.deepEqual(calls.surface_scale, [[7, 180]], '144 dpi is 1.5x in 120ths')
  await mapper.sync(state)
  assert.equal(calls.decoration.length, 1, 'the announcement happens once')
})

await test('wl_surface buffer scale paints into the scaled destination rectangle', async () => {
  const state = new_state(800, 600)
  const { mapper } = await headless_map(state)
  await mapper.handle({ type: EVENT_TYPES.BUFFER_SCALE, a: 7, b: 2 })
  await mapper.handle({ type: EVENT_TYPES.BUFFER_TRANSFORM, a: 7, b: 0 })
  await mapper.handle({ type: EVENT_TYPES.COMMIT, a: 7, b: 5, width: 200, height: 100, stride: 800 })
  const entry = mapper.surfaces.get(7)
  assert.equal(entry.bufferScale, 2)
  const image = renderer_of(state).ops.filter((op) => op.kind === 'image').at(-1)
  assert.deepEqual({ width: image.src.width, height: image.src.height }, { width: 200, height: 100 })
  assert.deepEqual({ width: image.dst.width, height: image.dst.height }, { width: 100, height: 50 })
})

await test('wp_viewport source and destination crop and scale the painted buffer', async () => {
  const state = new_state(800, 600)
  const { mapper } = await headless_map(state)
  await mapper.handle({
    type: EVENT_TYPES.VIEWPORT_SOURCE,
    a: 7,
    b: 10 * 256,
    c: 5 * 256,
    width: 100 * 256,
    height: 50 * 256,
  })
  await mapper.handle({ type: EVENT_TYPES.VIEWPORT_DEST, a: 7, b: 100, c: 50 })
  await mapper.handle({ type: EVENT_TYPES.COMMIT, a: 7, b: 5, width: 200, height: 100, stride: 800 })
  const entry = mapper.surfaces.get(7)
  assert.deepEqual(entry.viewport.destination, { width: 100, height: 50 })
  const image = renderer_of(state).ops.filter((op) => op.kind === 'image').at(-1)
  assert.deepEqual(image.src, { x: 10, y: 5, width: 100, height: 50 })
  assert.deepEqual({ x: image.dst.x, y: image.dst.y, width: image.dst.width, height: image.dst.height }, {
    x: 0,
    y: 0,
    width: 100,
    height: 50,
  })
  await mapper.handle({ type: EVENT_TYPES.VIEWPORT_SOURCE, a: 7, b: -1, c: -1 })
  await mapper.handle({ type: EVENT_TYPES.VIEWPORT_DEST, a: 7, b: -1, c: -1 })
  assert.equal(entry.viewport.source, null)
  assert.equal(entry.viewport.destination, null)
})

await test('a 90 degree buffer transform swaps the surface logical size', async () => {
  const state = new_state(800, 600)
  const { mapper } = await headless_map(state)
  await mapper.handle({ type: EVENT_TYPES.BUFFER_TRANSFORM, a: 7, b: 1 })
  await mapper.handle({ type: EVENT_TYPES.COMMIT, a: 7, b: 5, width: 200, height: 100, stride: 800 })
  const image = renderer_of(state).ops.filter((op) => op.kind === 'image').at(-1)
  assert.deepEqual({ width: image.dst.width, height: image.dst.height }, { width: 100, height: 200 })
})

await test('input and opaque regions and damage are applied on commit', async () => {
  const state = new_state(800, 600)
  const { mapper } = await headless_map(state)
  await mapper.handle({ type: EVENT_TYPES.REGION_RESET, a: 7, b: 0 })
  await mapper.handle({ type: EVENT_TYPES.REGION_RECT, a: 7, b: 0, c: 10, d: 20, width: 30, height: 40 })
  await mapper.handle({ type: EVENT_TYPES.REGION_RESET, a: 7, b: 1 })
  await mapper.handle({ type: EVENT_TYPES.REGION_RECT, a: 7, b: 1, c: 0, d: 0, width: 50, height: 60 })
  await mapper.handle({ type: EVENT_TYPES.DAMAGE, a: 7, b: 1, c: 2, width: 5, height: 6 })
  await mapper.handle({ type: EVENT_TYPES.DAMAGE_BUFFER, a: 7, b: 1, c: 2, width: 4, height: 4 })
  await mapper.handle({ type: EVENT_TYPES.COMMIT, a: 7, b: 5, width: 100, height: 100, stride: 400 })
  const entry = mapper.surfaces.get(7)
  const window = state.resources.get(entry.window.id)
  assert.deepEqual(stored_shape(window, 'input'), [{ x: 10, y: 20, width: 30, height: 40 }])
  const opaque = get_property(window, state.atoms.intern('_NET_WM_OPAQUE_REGION'))
  const view = new DataView(opaque.data.buffer, opaque.data.byteOffset, opaque.data.byteLength)
  assert.deepEqual([0, 4, 8, 12].map((offset) => view.getUint32(offset, true)), [0, 0, 50, 60])
  assert.deepEqual(entry.damage, [])
  assert.deepEqual(entry.damageBuffer, [])
})

await test('toplevel size hints, parent, window geometry and ack configure update the window', async () => {
  const state = new_state(800, 600)
  state.scale = { milli: 1500 }
  const { mapper } = setup_with(state)
  const parent = await open_surface(mapper, 8)
  await mapper.handle({ type: EVENT_TYPES.TOPLEVEL, a: 8, text: 'parent' })
  const entry = await open_surface(mapper, 7)
  await mapper.handle({ type: EVENT_TYPES.TOPLEVEL, a: 7, text: 'child' })
  await mapper.handle({ type: EVENT_TYPES.MIN_SIZE, a: 7, b: 100, c: 50 })
  await mapper.handle({ type: EVENT_TYPES.MAX_SIZE, a: 7, b: 800, c: 600 })
  const hints = get_property(entry.window, state.atoms.intern('WM_NORMAL_HINTS'))
  const view = new DataView(hints.data.buffer, hints.data.byteOffset, hints.data.byteLength)
  assert.deepEqual([20, 24, 28, 32].map((offset) => view.getUint32(offset, true)), [150, 75, 1200, 900])
  await mapper.handle({ type: EVENT_TYPES.SET_PARENT, a: 7, b: 8 })
  await mapper.sync(state)
  const transient = get_property(entry.window, state.atoms.intern('WM_TRANSIENT_FOR'))
  const target = new DataView(transient.data.buffer, transient.data.byteOffset, transient.data.byteLength)
  assert.equal(target.getUint32(0, true), parent.window.id)
  assert.equal(entry.parentSurface, 8)
  await mapper.handle({ type: EVENT_TYPES.WINDOW_GEOMETRY, a: 7, b: 1, c: 2, width: 300, height: 200 })
  await mapper.handle({ type: EVENT_TYPES.ACK_CONFIGURE, a: 7, b: 33 })
  assert.deepEqual(entry.geometry, { x: 1, y: 2, width: 300, height: 200 })
  assert.equal(entry.ackedSerial, 33)
})

await test('popup placement and reposition convert logical offsets to parent pixels', async () => {
  const state = new_state(800, 600)
  state.scale = { milli: 1500 }
  const { mapper } = setup_with(state)
  const popup = await open_surface(mapper, 1)
  const parent = await open_surface(mapper, 2)
  await mapper.handle({ type: EVENT_TYPES.TOPLEVEL, a: 2, text: '' })
  parent.window.x = 100
  parent.window.y = 50
  await mapper.handle({ type: EVENT_TYPES.POPUP, a: 1, b: 2, c: 20, d: 10 })
  assert.deepEqual([popup.window.x, popup.window.y], [130, 65])
  await mapper.handle({ type: EVENT_TYPES.POPUP_REPOSITION, a: 1, b: 9, c: 40, d: 20 })
  assert.deepEqual([popup.window.x, popup.window.y], [160, 80])
  await mapper.handle({ type: EVENT_TYPES.POPUP_GRAB, a: 1, b: 1 })
  assert.deepEqual(popup.grab, { seat: 1 })
})

await test('a scale change re-sends configure in logical units', async () => {
  const state = new_state(800, 600)
  const { calls, commands } = recorder()
  const mapper = create_surface_mapper(state, commands)
  await open_surface(mapper, 7)
  await mapper.handle({ type: EVENT_TYPES.TOPLEVEL, a: 7, text: '' })
  await mapper.sync(state)
  assert.deepEqual(calls.configure[0], [7, 640, 480, 0, 0])
  state.scale = { milli: 1500 }
  await mapper.sync(state)
  assert.deepEqual(calls.configure[1], [7, 427, 320, 0, 0])
})
