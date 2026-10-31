// wayland-surface — the pure decisions that map a wl_surface onto an X window.

import { test, assert } from 'test:runner'
import { EVENT_MASK } from '../src/protocol/opcodes.js'
import { get_property } from '../src/server/properties.js'
import { create_state } from '../src/server/state.js'
import { root_window } from '../src/server/windows.js'
import { EVENT_TYPES } from '../src/wayland/events.js'
import { create_surface_mapper } from '../src/wayland/surface.js'

const encoder = new TextEncoder()

const recorder = () => {
  const calls = { configure: [], frame_done: [], release_buffer: [], close_surface: [], buffer_copy: [] }
  const record = (name) => (...args) => {
    calls[name].push(args)
    return Promise.resolve(0)
  }
  return {
    calls,
    commands: {
      configure: record('configure'),
      frame_done: record('frame_done'),
      release_buffer: record('release_buffer'),
      close_surface: record('close_surface'),
      buffer_copy: record('buffer_copy'),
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
  const state = create_state({ width: 800, height: 600 })
  if (wm) wm_client(state)
  const { calls, commands } = recorder()
  return { state, calls, mapper: create_surface_mapper(state, commands) }
}

const open_surface = async (mapper, id = 7) => {
  await mapper.handle({ type: EVENT_TYPES.SURFACE_NEW, a: id })
  return mapper.surfaces.get(id)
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

await test('only one frame callback is outstanding per surface', async () => {
  const { calls, mapper } = setup()
  await open_surface(mapper)
  await mapper.handle({ type: EVENT_TYPES.FRAME, a: 7, b: 11 })
  await mapper.handle({ type: EVENT_TYPES.FRAME, a: 7, b: 12 })
  assert.equal(calls.frame_done.length, 1, 'the older callback is retired when a new one arrives')
  assert.equal(calls.frame_done[0][0], 7)
  assert.equal(calls.frame_done[0][1], 11)
  await mapper.present()
  assert.equal(calls.frame_done.length, 2)
  assert.equal(calls.frame_done[1][1], 12)
})

const wm_client_events = (state) => state.clients.some((client) => client.id === 99 && client.out.length > 0)
