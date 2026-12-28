// shape-input — hit testing and pointer crossings follow the effective input
// shape (explicit input, else bounding, else the content rectangle).

import { assert, test } from 'test:runner'
import { EVENT, EVENT_MASK, NOTIFY_DETAIL } from 'rt:x11/server/protocol/opcodes.js'
import { SHAPE, SHAPE_KIND, SHAPE_OP } from 'rt:x11/server/protocol/shape.js'
import { create_window, set_event_mask } from 'rt:x11/server/windows.js'
import { pointer_window } from '../src/server/input.js'
import { create_client } from '../src/server/connection.js'
import { i16, open_client, request, send, u16, u32 } from './wire.js'

const CROSS_MASK = EVENT_MASK.EnterWindow | EVENT_MASK.LeaveWindow

const view_of = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const major_of = (state) => state.byName.get('SHAPE').major

const add_window = (
  state,
  client,
  parent,
  id,
  box,
  { mapped = true, borderWidth = 0, windowClass = 1, attributes = {} } = {},
) => {
  const record = create_window(state, client, parent, id, {
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    borderWidth,
    depth: 24,
    windowClass,
    visual: state.screen.rootVisual,
    attributes,
  })
  record.mapped = mapped
  return record
}

const shape_rects = (state, client, window, kind, op, rects, x = 0, y = 0) =>
  send(
    state,
    client,
    request(major_of(state), SHAPE.Rectangles, [
      op,
      kind,
      0,
      0,
      ...u32(window),
      ...i16(x),
      ...i16(y),
      ...rects.flatMap((box) => [...i16(box.x), ...i16(box.y), ...u16(box.width), ...u16(box.height)]),
    ]),
  )

const place = (state, x, y) => {
  state.input.pointer.x = x
  state.input.pointer.y = y
  state.hooks.input.sync_pointer_focus(state)
}

const at = (state, x, y) => {
  state.input.pointer.x = x
  state.input.pointer.y = y
}

const parse_crossing = (bytes) => {
  const view = view_of(bytes)
  return {
    type: bytes[0],
    detail: bytes[1],
    event: view.getUint32(12, true),
    child: view.getUint32(16, true),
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
  const lower = add_window(state, client, root, client.base | 0x100, { x: 100, y: 100, width: 100, height: 100 })
  const upper = add_window(state, client, root, client.base | 0x101, { x: 100, y: 100, width: 100, height: 100 })
  return { state, client, root, lower, upper }
}

await test('a bounding shape hole skips the top window and hits the one below', () => {
  const { state, client, root, lower, upper } = scene()
  shape_rects(state, client, upper.id, SHAPE_KIND.Bounding, SHAPE_OP.Set, [{ x: 0, y: 0, width: 50, height: 50 }])
  at(state, 175, 175)
  assert.equal(pointer_window(state).id, lower.id, 'outside the shape falls through to the window below')
  at(state, 110, 110)
  assert.equal(pointer_window(state).id, upper.id, 'inside the shape hits the shaped window')
  assert.equal(root.id, state.screen.root, 'root exists')
})

await test('an empty input shape makes a window click-through', () => {
  const { state, client, lower, upper } = scene()
  shape_rects(state, client, upper.id, SHAPE_KIND.Input, SHAPE_OP.Set, [])
  at(state, 150, 150)
  assert.equal(pointer_window(state).id, lower.id, 'an empty input shape takes no pointer')
})

await test('a small input shape restricts hit testing independently of the full box', () => {
  const { state, client, lower, upper } = scene()
  shape_rects(state, client, upper.id, SHAPE_KIND.Input, SHAPE_OP.Set, [{ x: 0, y: 0, width: 10, height: 10 }])
  at(state, 130, 130)
  assert.equal(pointer_window(state).id, lower.id, 'outside the input shape skips the window')
  at(state, 105, 105)
  assert.equal(pointer_window(state).id, upper.id, 'inside the input shape hits the window')
})

await test('the default input shape follows the bounding shape and explicit input overrides it', () => {
  const { state, client, lower, upper } = scene()
  shape_rects(state, client, upper.id, SHAPE_KIND.Bounding, SHAPE_OP.Set, [{ x: 0, y: 0, width: 50, height: 50 }])
  at(state, 175, 175)
  assert.equal(pointer_window(state).id, lower.id, 'the bounding hole blocks hit testing by default')
  shape_rects(state, client, upper.id, SHAPE_KIND.Input, SHAPE_OP.Set, [{ x: 0, y: 0, width: 100, height: 100 }])
  at(state, 175, 175)
  assert.equal(pointer_window(state).id, upper.id, 'an explicit input shape replaces the default')
})

await test('an InputOnly window follows its input shape too', () => {
  const { state, client, root, upper } = scene()
  const overlay = add_window(state, client, root, client.base | 0x102, { x: 100, y: 100, width: 100, height: 100 }, {
    windowClass: 2,
  })
  shape_rects(state, client, overlay.id, SHAPE_KIND.Input, SHAPE_OP.Set, [{ x: 0, y: 0, width: 10, height: 10 }])
  at(state, 150, 150)
  assert.equal(pointer_window(state).id, upper.id, 'outside an InputOnly input shape passes through')
  at(state, 105, 105)
  assert.equal(pointer_window(state).id, overlay.id, 'inside its input shape receives the pointer')
})

await test('changing a shape under a stationary pointer crosses and updates the cursor', () => {
  const { state, client, root, lower, upper } = scene()
  const CROSS_ID = client.base | 0x150
  const TEXT_ID = client.base | 0x151
  state.resources.set(CROSS_ID, { type: 'cursor', id: CROSS_ID, owner: client.id, kind: 'glyph', sourceChar: 34 })
  state.resources.set(TEXT_ID, { type: 'cursor', id: TEXT_ID, owner: client.id, kind: 'glyph', sourceChar: 152 })
  lower.attributes.cursor = CROSS_ID
  upper.attributes.cursor = TEXT_ID
  const observer = create_client(state, 0, 'observer')
  observer.setupDone = true
  for (const window of [root, lower, upper]) set_event_mask(window, observer, CROSS_MASK)
  place(state, 150, 150)
  assert.equal(pointer_window(state).id, upper.id, 'the pointer starts on the top window')
  assert.equal(state.pointerCursor, TEXT_ID, 'the top window cursor is installed')
  assert.equal(state.cursor.name, 'text', 'the glyph cursor shape is applied')
  observer.out.length = 0

  shape_rects(state, client, upper.id, SHAPE_KIND.Input, SHAPE_OP.Set, [])
  assert.deepEqual(summary(crossings(observer)), [
    [EVENT.LeaveNotify, upper.id, NOTIFY_DETAIL.Nonlinear, 0],
    [EVENT.EnterNotify, lower.id, NOTIFY_DETAIL.Nonlinear, 0],
  ], 'the hole moves the pointer to the window below')
  assert.equal(state.pointerCursor, CROSS_ID, 'the cursor follows the new window')
  assert.equal(state.cursor.name, 'crosshair', 'the lower window cursor art is installed')

  shape_rects(state, client, upper.id, SHAPE_KIND.Input, SHAPE_OP.Set, [{ x: 0, y: 0, width: 100, height: 100 }])
  assert.deepEqual(summary(crossings(observer)), [
    [EVENT.LeaveNotify, lower.id, NOTIFY_DETAIL.Nonlinear, 0],
    [EVENT.EnterNotify, upper.id, NOTIFY_DETAIL.Nonlinear, 0],
  ], 'restoring the shape returns the pointer to the top window')
  assert.equal(state.pointerCursor, TEXT_ID, 'the cursor returns to the top window')
})

await test('a shape change marks the window and ancestors damaged', () => {
  const { state, client, root, upper } = scene()
  state.pendingDamage.length = 0
  shape_rects(state, client, upper.id, SHAPE_KIND.Bounding, SHAPE_OP.Set, [{ x: 0, y: 0, width: 20, height: 20 }])
  const drawables = new Set(state.pendingDamage.map((entry) => entry.drawable))
  assert.ok(drawables.has(upper.id), 'the shaped window is damaged')
  assert.ok(drawables.has(root.id), 'the root is damaged for the holes')
})
