// wayland-surface — the pure decisions that map a wl_surface onto an X window.

import { test, assert } from 'test:runner'
import { EVENT_MASK } from 'rt:x11/server/protocol/opcodes.js'
import { get_property } from 'rt:x11/server/properties.js'
import { stored_shape } from 'rt:x11/server/shapes.js'
import { renderer_of } from '../src/server/render_ops.js'
import { create_state } from '../src/server/state.js'
import { root_window } from 'rt:x11/server/windows.js'
import { dmabuf_format_supported } from '../src/wayland/dmabuf.js'
import { EVENT_TYPES } from '../src/wayland/events.js'
import { create_surface_mapper } from '../src/wayland/surface.js'

const encoder = new TextEncoder()
const new_state = (width, height) => create_state({
  width,
  height,
  mmWidth: Math.round((width * 25.4) / 96),
  mmHeight: Math.round((height * 25.4) / 96),
})

const recorder = () => {
  const calls = {
    configure: [], frame_done: [], release_buffer: [], close_surface: [], buffer_copy: [],
    buffer_fd: [], popup_done: [], decoration: [], surface_scale: [],
  }
  const record = (name, result = 0) => (...args) => {
    calls[name].push(args)
    return Promise.resolve(typeof result === 'function' ? result(...args) : result)
  }
  return {
    calls,
    commands: {
      configure: record('configure'),
      frame_done: record('frame_done'),
      release_buffer: record('release_buffer'),
      close_surface: record('close_surface'),
      buffer_copy: record('buffer_copy'),
      buffer_fd: record('buffer_fd'),
      popup_done: record('popup_done'),
      decoration: record('decoration'),
      surface_scale: record('surface_scale'),
    },
  }
}

const wm_client = (state, id = 99) => {
  const client = { id, out: [], sequence: 0, little: true, closed: false }
  state.clients.push(client)
  root_window(state).attributes.eventMasks.set(id, EVENT_MASK.SubstructureRedirect)
  return client
}

const setup = ({ wm = false } = {}) => {
  const state = new_state(800, 600)
  if (wm) wm_client(state)
  const { calls, commands } = recorder()
  return { state, calls, mapper: create_surface_mapper(state, commands) }
}

const open_surface = async (mapper, id = 7) => {
  await mapper.handle({ type: EVENT_TYPES.SURFACE_NEW, a: id })
  return mapper.surfaces.get(id)
}

const refused_fd = (calls) => (...args) => {
  calls.buffer_fd.push(args)
  return Promise.resolve(-1)
}

const text_of = (property) => new TextDecoder().decode(property.data)

await test('SURFACE_NEW makes an unmapped, non-override-redirect X window', async () => {
  const { state, mapper } = setup()
  const entry = await open_surface(mapper)
  assert.ok(entry.window !== null, 'the surface has a window')
  assert.equal(entry.window.mapped, false, 'it stays unmapped until a toplevel arrives')
  assert.equal(entry.window.attributes.overrideRedirect, false, 'the WM can manage it')
  assert.equal(entry.window.width, 640)
  assert.equal(entry.window.height, 480)
  assert.ok(root_window(state).children.includes(entry.window.id), 'it is a child of the root')
})

await test('a WM-managed toplevel is mapped by the WM, then configured at its size', async () => {
  const { state, calls, mapper } = setup({ wm: true })
  const entry = await open_surface(mapper)
  await mapper.handle({ type: EVENT_TYPES.TOPLEVEL, a: 7, text: 'dominux-test' })
  await mapper.sync(state)
  assert.equal(entry.window.mapped, false, 'the server only asks the WM to map it')
  assert.equal(calls.configure.length, 0, 'nothing to configure before the window is mapped')
  assert.ok(wm_client_events(state), 'the WM saw a MapRequest')
  entry.window.mapped = true
  entry.window.width = 300
  entry.window.height = 200
  await mapper.sync(state)
  assert.deepEqual(calls.configure, [[7, 300, 200, 0, 0]], 'configure follows the X window size')
  await mapper.sync(state)
  assert.equal(calls.configure.length, 1, 'the same size is not configured twice')
})

await test('a bare session maps the toplevel itself', async () => {
  const { state, calls, mapper } = setup()
  const entry = await open_surface(mapper)
  await mapper.handle({ type: EVENT_TYPES.TOPLEVEL, a: 7, text: '' })
  await mapper.sync(state)
  assert.equal(entry.window.mapped, true, 'with no WM the server maps it')
  assert.deepEqual(calls.configure, [[7, 640, 480, 0, 0]], 'the unmapped window is configured')
})

await test('TITLE and app_id become the window properties a WM reads', async () => {
  const { state, mapper } = setup()
  const entry = await open_surface(mapper)
  await mapper.handle({ type: EVENT_TYPES.TOPLEVEL, a: 7, text: 'dominux-test' })
  await mapper.handle({ type: EVENT_TYPES.TITLE, a: 7, text: 'waylandX hello' })
  const net_name = get_property(entry.window, state.atoms.intern('_NET_WM_NAME'))
  const name = get_property(entry.window, state.atoms.intern('WM_NAME'))
  const klass = get_property(entry.window, state.atoms.intern('WM_CLASS'))
  assert.equal(text_of(net_name), 'waylandX hello')
  assert.equal(net_name.type, state.atoms.intern('UTF8_STRING'))
  assert.equal(text_of(name), 'waylandX hello')
  assert.deepEqual([...klass.data], [...encoder.encode('dominux-test\0dominux-test\0')])
})

await test('WM_NORMAL_HINTS carries the reported size and limits', async () => {
  const { state, mapper } = setup()
  const entry = await open_surface(mapper)
  await mapper.handle({ type: EVENT_TYPES.TOPLEVEL, a: 7, text: 'app' })
  const hints = get_property(entry.window, state.atoms.intern('WM_NORMAL_HINTS'))
  assert.equal(hints.format, 32)
  const view = new DataView(hints.data.buffer, hints.data.byteOffset, hints.data.byteLength)
  assert.equal(view.getUint32(0, true) & 8, 8, 'PSize is set')
  assert.equal(view.getUint32(12, true), 640)
  assert.equal(view.getUint32(16, true), 480)
})

await test('SURFACE_DEL destroys the mapped window and forgets the surface', async () => {
  const { state, calls, mapper } = setup()
  const entry = await open_surface(mapper)
  entry.window.mapped = true
  await mapper.sync(state)
  const id = entry.window.id
  await mapper.handle({ type: EVENT_TYPES.SURFACE_DEL, a: 7 })
  assert.equal(state.resources.get(id), undefined, 'the resource is gone')
  assert.ok(!root_window(state).children.includes(id), 'the window left the tree')
  assert.equal(mapper.surfaces.has(7), false)
  assert.equal(calls.close_surface.length, 0, 'a client-initiated destroy is not echoed back')
})

await test('an X window destroyed by the WM closes the Wayland surface once', async () => {
  const { state, calls, mapper } = setup()
  const entry = await open_surface(mapper)
  entry.window.mapped = true
  await mapper.sync(state)
  state.resources.delete(entry.window.id)
  await mapper.sync(state)
  await mapper.sync(state)
  assert.deepEqual(calls.close_surface, [[7]])
  assert.equal(mapper.surfaces.has(7), false)
})

await test('a refused dmabuf fd falls back to dxwl_buffer_copy', async () => {
  const state = new_state(800, 600)
  const { calls, commands } = recorder()
  state.backend = { headless: true }
  commands.buffer_fd = refused_fd(calls)
  const mapper = create_surface_mapper(state, commands)
  await open_surface(mapper)
  await mapper.handle({ type: EVENT_TYPES.TOPLEVEL, a: 7, text: '' })
  await mapper.sync(state)
  await mapper.handle({ type: EVENT_TYPES.COMMIT, a: 7, b: 5, width: 10, height: 10, stride: 40 })
  assert.equal(calls.buffer_fd.length, 1, 'the dmabuf plane was offered')
  assert.equal(calls.buffer_copy.length, 1, 'the shared-memory copy took over')
  assert.deepEqual(calls.release_buffer, [[5]], 'the buffer is released after the copy')
})

await test('a popup maps override-redirect at the parent origin plus its offset', async () => {
  const { state, mapper } = setup()
  const popup = await open_surface(mapper, 1)
  const parent = await open_surface(mapper, 2)
  await mapper.handle({ type: EVENT_TYPES.TOPLEVEL, a: 2, text: '' })
  parent.window.x = 100
  parent.window.y = 50
  await mapper.handle({ type: EVENT_TYPES.POPUP, a: 1, b: 2, c: 20, d: 30 })
  assert.equal(popup.kind, 'popup')
  assert.equal(popup.window.attributes.overrideRedirect, true, 'the WM does not manage a popup')
  assert.equal(popup.window.mapped, true)
  assert.deepEqual([popup.window.x, popup.window.y], [120, 80], 'the X window is rooted at parent + offset')
  const children = root_window(state).children
  assert.ok(children.indexOf(popup.window.id) > children.indexOf(parent.window.id), 'the popup stacks above its parent')
  await mapper.handle({ type: EVENT_TYPES.COMMIT, a: 1, b: 9, width: 40, height: 30, stride: 160 })
  assert.deepEqual([popup.window.width, popup.window.height], [40, 30], 'the popup follows its commits')
})

await test('a subsurface draws into its parent window and clips to the parent', async () => {
  const state = new_state(200, 200)
  const { calls, commands } = recorder()
  state.backend = { headless: true }
  commands.buffer_fd = refused_fd(calls)
  const mapper = create_surface_mapper(state, commands)
  const parent = await open_surface(mapper, 10)
  const child = await open_surface(mapper, 11)
  parent.window.width = 100
  parent.window.height = 100
  await mapper.handle({ type: EVENT_TYPES.SUBSURFACE, a: 11, b: 10 })
  await mapper.handle({ type: EVENT_TYPES.SUBSURFACE_PLACE, a: 11, c: 90, d: 90 })
  assert.equal(child.window, null, 'a subsurface is not an X window')
  assert.equal(child.kind, 'subsurface')
  await mapper.handle({ type: EVENT_TYPES.COMMIT, a: 11, b: 5, width: 50, height: 50, stride: 200 })
  const renderer = renderer_of(state)
  const image = renderer.ops.filter((op) => op.kind === 'image').at(-1)
  assert.ok(image !== undefined, 'the child buffer is painted into the parent image')
  assert.deepEqual(image.clip, { x: 90, y: 90, width: 10, height: 10 }, 'only the part inside the parent is drawn')
})

await test('dmabuf formats accept ARGB/XRGB/ABGR/XBGR and 10-bit layouts', () => {
  assert.equal(dmabuf_format_supported(0x34325241), true, 'ARGB8888')
  assert.equal(dmabuf_format_supported(0x34325258), true, 'XRGB8888')
  assert.equal(dmabuf_format_supported(0x34324241), true, 'ABGR8888')
  assert.equal(dmabuf_format_supported(0x34324258), true, 'XBGR8888')
  assert.equal(dmabuf_format_supported(0x30335258), true, 'XRGB2101010')
  assert.equal(dmabuf_format_supported(0x30334241), true, 'ABGR2101010')
  assert.equal(dmabuf_format_supported(0x12345678), false, 'an unknown fourcc is rejected')
})

await test('a cursor-role surface drops its X window and never maps one', async () => {
  const { state, mapper } = setup()
  const entry = await open_surface(mapper, 9)
  const window = entry.window
  assert.ok(window !== null, 'the plain surface briefly had a window')
  await mapper.handle({ type: EVENT_TYPES.CURSOR, a: 9, b: 1, c: 4, d: 6 })
  assert.equal(entry.cursor, true)
  assert.equal(entry.kind, 'cursor')
  assert.deepEqual(entry.hotspot, { x: 4, y: 6 })
  assert.equal(entry.window, null, 'the cursor surface has no X window')
  assert.equal(state.resources.get(window.id), undefined, 'the transient window was destroyed')
  await mapper.sync(state)
  assert.equal(entry.window, null, 'sync does not recreate a window for a cursor surface')
})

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

const wm_client_events = (state) => state.clients.some((client) => client.id === 99 && client.out.length > 0)

const headless_map = async (state, id = 7) => {
  const { calls, commands } = recorder()
  state.backend = { headless: true }
  commands.buffer_fd = refused_fd(calls)
  const mapper = create_surface_mapper(state, commands)
  await open_surface(mapper, id)
  await mapper.handle({ type: EVENT_TYPES.TOPLEVEL, a: id, text: '' })
  await mapper.sync(state)
  return { calls, commands, mapper }
}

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
    type: EVENT_TYPES.VIEWPORT_SOURCE, a: 7,
    b: 10 * 256, c: 5 * 256, width: 100 * 256, height: 50 * 256,
  })
  await mapper.handle({ type: EVENT_TYPES.VIEWPORT_DEST, a: 7, b: 100, c: 50 })
  await mapper.handle({ type: EVENT_TYPES.COMMIT, a: 7, b: 5, width: 200, height: 100, stride: 800 })
  const entry = mapper.surfaces.get(7)
  assert.deepEqual(entry.viewport.destination, { width: 100, height: 50 })
  const image = renderer_of(state).ops.filter((op) => op.kind === 'image').at(-1)
  assert.deepEqual(image.src, { x: 10, y: 5, width: 100, height: 50 })
  assert.deepEqual({ x: image.dst.x, y: image.dst.y, width: image.dst.width, height: image.dst.height },
    { x: 0, y: 0, width: 100, height: 50 })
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

const setup_with = (state) => {
  const { calls, commands } = recorder()
  state.backend = { headless: true }
  return { calls, commands, mapper: create_surface_mapper(state, commands) }
}
