// wayland-surface — the pure decisions that map a wl_surface onto an X window.

import { assert, test } from 'test:runner'
import { get_property } from 'rt:x11/server/properties.js'
import { renderer_of } from '../src/server/render_ops.js'
import { root_window } from 'rt:x11/server/windows.js'
import { dmabuf_format_supported } from '../src/wayland/dmabuf.js'
import { EVENT_TYPES } from '../src/wayland/events.js'
import { create_surface_mapper } from '../src/wayland/surface.js'
import {
  encoder,
  new_state,
  open_surface,
  recorder,
  refused_fd,
  setup,
  text_of,
  wm_client_events,
} from './wayland-surface-helpers.js'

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
