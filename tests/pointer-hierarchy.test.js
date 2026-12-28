// pointer-hierarchy — crossings and cursor follow window map/unmap/configure/
// restack/reparent/destroy under a stationary pointer.

import { assert, test } from 'test:runner'
import { CORE, EVENT, EVENT_MASK, NOTIFY_DETAIL } from 'rt:x11/server/protocol/opcodes.js'
import { create_window, set_event_mask } from 'rt:x11/server/windows.js'
import { pointer_window } from '../src/server/input.js'
import { create_client } from '../src/server/connection.js'
import { i16, open_client, request, send, u16, u32 } from './wire.js'

const CROSS_MASK = EVENT_MASK.EnterWindow | EVENT_MASK.LeaveWindow

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const observer = (state) => {
  const client = create_client(state, 0, 'observer')
  client.setupDone = true
  return client
}

const add_window = (state, client, parent, id, box, { mapped = true, borderWidth = 0, attributes = {} } = {}) => {
  const record = create_window(state, client, parent, id, {
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    borderWidth,
    depth: 24,
    windowClass: 1,
    visual: state.screen.rootVisual,
    attributes,
  })
  record.mapped = mapped
  return record
}

const select = (seen, window) => set_event_mask(window, seen, CROSS_MASK)

const place = (state, x, y) => {
  state.input.pointer.x = x
  state.input.pointer.y = y
  state.hooks.input.sync_pointer_focus(state)
}

const parse_crossing = (bytes) => {
  const v = view(bytes)
  return {
    type: bytes[0],
    detail: bytes[1],
    event: v.getUint32(12, true),
    child: v.getUint32(16, true),
    rootX: v.getInt16(20, true),
    rootY: v.getInt16(22, true),
  }
}

const crossings = (client) => {
  const events = client.out.filter((bytes) => bytes[0] === EVENT.EnterNotify || bytes[0] === EVENT.LeaveNotify)
    .map(parse_crossing)
  client.out.length = 0
  return events
}

const summary = (events) => events.map((event) => [event.type, event.event, event.detail, event.child])

const scene = () => {
  const { state, client } = open_client()
  const root = state.resources.get(state.screen.root)
  const seen = observer(state)
  return { state, client, root, seen }
}

await test('mapping and unmapping a window under the pointer emits crossings', () => {
  const { state, client, root, seen } = scene()
  const window = add_window(state, client, root, client.base | 0x100, { x: 100, y: 100, width: 100, height: 100 }, {
    mapped: false,
  })
  place(state, 150, 150)
  select(seen, root)
  select(seen, window)
  seen.out.length = 0

  send(state, client, request(CORE.MapWindow, 0, u32(window.id)))
  assert.deepEqual(summary(crossings(seen)), [
    [EVENT.LeaveNotify, root.id, NOTIFY_DETAIL.Inferior, window.id],
    [EVENT.EnterNotify, window.id, NOTIFY_DETAIL.Ancestor, 0],
  ], 'the new window takes the pointer from the root')

  send(state, client, request(CORE.UnmapWindow, 0, u32(window.id)))
  assert.deepEqual(summary(crossings(seen)), [
    [EVENT.LeaveNotify, window.id, NOTIFY_DETAIL.Ancestor, 0],
    [EVENT.EnterNotify, root.id, NOTIFY_DETAIL.Inferior, 0],
  ], 'the unmapped window loses the pointer back to the root')
})

await test('mapping and unmapping subwindows crosses to the child under the pointer', () => {
  const { state, client, root, seen } = scene()
  const parent = add_window(state, client, root, client.base | 0x105, { x: 100, y: 100, width: 200, height: 200 })
  const child = add_window(state, client, parent, client.base | 0x106, { x: 10, y: 10, width: 100, height: 100 }, {
    mapped: false,
  })
  place(state, 120, 120)
  select(seen, parent)
  select(seen, child)
  seen.out.length = 0

  send(state, client, request(CORE.MapSubwindows, 0, u32(parent.id)))
  assert.deepEqual(summary(crossings(seen)), [
    [EVENT.LeaveNotify, parent.id, NOTIFY_DETAIL.Inferior, child.id],
    [EVENT.EnterNotify, child.id, NOTIFY_DETAIL.Ancestor, 0],
  ], 'MapSubwindows hands the pointer to the mapped child')

  send(state, client, request(CORE.UnmapSubwindows, 0, u32(parent.id)))
  assert.deepEqual(summary(crossings(seen)), [
    [EVENT.LeaveNotify, child.id, NOTIFY_DETAIL.Ancestor, 0],
    [EVENT.EnterNotify, parent.id, NOTIFY_DETAIL.Inferior, 0],
  ], 'UnmapSubwindows returns the pointer to the parent')
})

await test('moving a window off and back under the pointer crosses on both configure requests', () => {
  const { state, client, root, seen } = scene()
  const window = add_window(state, client, root, client.base | 0x110, { x: 100, y: 100, width: 100, height: 100 })
  place(state, 150, 150)
  select(seen, window)
  seen.out.length = 0

  send(
    state,
    client,
    request(CORE.ConfigureWindow, 0, [...u32(window.id), ...u16(3), ...u16(0), ...u32(300), ...u32(300)]),
  )
  assert.deepEqual(summary(crossings(seen)), [
    [EVENT.LeaveNotify, window.id, NOTIFY_DETAIL.Ancestor, 0],
  ], 'moving the window away emits Leave on the window')

  send(
    state,
    client,
    request(CORE.ConfigureWindow, 0, [...u32(window.id), ...u16(3), ...u16(0), ...u32(100), ...u32(100)]),
  )
  assert.deepEqual(summary(crossings(seen)), [
    [EVENT.EnterNotify, window.id, NOTIFY_DETAIL.Ancestor, 0],
  ], 'moving it back under the pointer emits Enter')
})

await test('lowering the window under the pointer crosses to the one below it', () => {
  const { state, client, root, seen } = scene()
  const lower = add_window(state, client, root, client.base | 0x120, { x: 100, y: 100, width: 200, height: 200 })
  const upper = add_window(state, client, root, client.base | 0x121, { x: 120, y: 120, width: 100, height: 100 })
  place(state, 150, 150)
  select(seen, lower)
  select(seen, upper)
  seen.out.length = 0

  send(state, client, request(CORE.CirculateWindow, 1, u32(upper.id)))
  assert.deepEqual(summary(crossings(seen)), [
    [EVENT.LeaveNotify, upper.id, NOTIFY_DETAIL.Nonlinear, 0],
    [EVENT.EnterNotify, lower.id, NOTIFY_DETAIL.Nonlinear, 0],
  ], 'restacking crossings go between siblings with Nonlinear detail')
})

await test('reparenting a window away from the pointer crosses to the new window underneath', () => {
  const { state, client, root, seen } = scene()
  const frame = add_window(state, client, root, client.base | 0x130, { x: 0, y: 0, width: 800, height: 600 })
  const window = add_window(state, client, root, client.base | 0x131, { x: 100, y: 100, width: 100, height: 100 })
  place(state, 150, 150)
  select(seen, window)
  select(seen, frame)
  seen.out.length = 0

  send(state, client, request(CORE.ReparentWindow, 0, [...u32(window.id), ...u32(frame.id), ...i16(400), ...i16(400)]))
  assert.deepEqual(summary(crossings(seen)), [
    [EVENT.LeaveNotify, window.id, NOTIFY_DETAIL.Nonlinear, 0],
    [EVENT.EnterNotify, frame.id, NOTIFY_DETAIL.Nonlinear, 0],
  ], 'the reparented window leaves and its new parent takes the pointer')
})

await test('destroying the window under the pointer emits Leave before the resource disappears', () => {
  const { state, client, root, seen } = scene()
  const window = add_window(state, client, root, client.base | 0x140, { x: 100, y: 100, width: 100, height: 100 })
  place(state, 150, 150)
  select(seen, window)
  select(seen, root)
  seen.out.length = 0

  send(state, client, request(CORE.DestroyWindow, 0, u32(window.id)))
  assert.deepEqual(summary(crossings(seen)), [
    [EVENT.LeaveNotify, window.id, NOTIFY_DETAIL.Ancestor, 0],
    [EVENT.EnterNotify, root.id, NOTIFY_DETAIL.Inferior, 0],
  ], 'the destroyed window still reports Leave with its old id')
  assert.equal(state.resources.has(window.id), false, 'the resource is gone after the crossing')
  assert.equal(state.input.pointer.window, root.id, 'the pointer now tracks the root')
})

await test('destroying an ancestor emits one crossing chain from the deepest pointer window', () => {
  const { state, client, root, seen } = scene()
  const parent = add_window(state, client, root, client.base | 0x145, { x: 100, y: 100, width: 200, height: 200 })
  const child = add_window(state, client, parent, client.base | 0x146, { x: 10, y: 10, width: 60, height: 60 })
  place(state, 120, 120)
  for (const window of [root, parent, child]) select(seen, window)
  seen.out.length = 0

  send(state, client, request(CORE.DestroyWindow, 0, u32(parent.id)))
  assert.deepEqual(summary(crossings(seen)), [
    [EVENT.LeaveNotify, child.id, NOTIFY_DETAIL.Ancestor, 0],
    [EVENT.LeaveNotify, parent.id, NOTIFY_DETAIL.Virtual, child.id],
    [EVENT.EnterNotify, root.id, NOTIFY_DETAIL.Inferior, 0],
  ], 'a destroyed subtree leaves as one crossing from the old deepest window to the root')
  assert.equal(state.resources.has(parent.id), false, 'the ancestor resource is gone')
  assert.equal(state.resources.has(child.id), false, 'the child resource is gone')
})

await test('the cursor follows crossings from map and unmap and window cursors', () => {
  const { state, client, root } = scene()
  const CROSS_ID = client.base | 0x150
  const TEXT_ID = client.base | 0x151
  state.resources.set(CROSS_ID, { type: 'cursor', id: CROSS_ID, owner: client.id, kind: 'glyph', sourceChar: 34 })
  state.resources.set(TEXT_ID, { type: 'cursor', id: TEXT_ID, owner: client.id, kind: 'glyph', sourceChar: 152 })
  const first = add_window(state, client, root, client.base | 0x152, { x: 100, y: 100, width: 100, height: 100 }, {
    attributes: { cursor: CROSS_ID },
  })
  const second = add_window(state, client, root, client.base | 0x153, { x: 100, y: 100, width: 100, height: 100 }, {
    mapped: false,
    attributes: { cursor: TEXT_ID },
  })
  place(state, 150, 150)
  assert.equal(state.pointerCursor, CROSS_ID, 'entering the first window installs its cursor')
  assert.equal(state.cursor.name, 'crosshair', 'the glyph cursor shape is applied')

  send(state, client, request(CORE.UnmapWindow, 0, u32(first.id)))
  assert.equal(state.pointerCursor, 0, 'unmapping restores the default cursor')
  assert.equal(state.cursor.name, 'default', 'the default shape is back')

  send(state, client, request(CORE.MapWindow, 0, u32(second.id)))
  assert.equal(state.pointerCursor, TEXT_ID, 'mapping the second window installs its cursor')
  assert.equal(state.cursor.name, 'text', 'the new shape follows the window under the pointer')
})

await test('pointer hit testing skips a window border and hits its content', () => {
  const { state, client, root } = scene()
  const window = add_window(state, client, root, client.base | 0x160, { x: 100, y: 100, width: 100, height: 80 }, {
    borderWidth: 3,
  })
  state.input.pointer.x = 101
  state.input.pointer.y = 101
  assert.equal(pointer_window(state).id, root.id, 'a pointer inside the border stays on the parent')
  state.input.pointer.x = 104
  state.input.pointer.y = 104
  assert.equal(pointer_window(state).id, window.id, 'the content rectangle starts after the border')
})
