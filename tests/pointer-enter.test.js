// pointer-enter — core EnterNotify/LeaveNotify and XI2 crossing semantics for
// ancestor, descendant and sibling transitions, plus focus and event order.

import { test, assert } from 'test:runner'
import { CORE, EVENT, EVENT_MASK, NOTIFY_DETAIL, NOTIFY_MODE } from 'rt:x11/server/protocol/opcodes.js'
import { XINPUT, XINPUT_EVENT, XI2_EVENT_MASK } from 'rt:x11/server/protocol/xinput.js'
import { create_window, set_event_mask } from 'rt:x11/server/windows.js'
import { button, motion } from '../src/server/input.js'
import { create_client } from '../src/server/connection.js'
import { named_body, open_client, request, send, u16, u32 } from './wire.js'

const SLOT = 65536
const CROSS_MASK = EVENT_MASK.EnterWindow | EVENT_MASK.LeaveWindow
const ALL_MASTER = 1

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const major_of = (state, client) =>
  send(state, client, request(CORE.QueryExtension, 0, named_body('XInputExtension'))).bytes[9]

const mask_entry = (deviceid, mask) => [...u16(deviceid), ...u16(1), ...u32(mask)]

const select_xi = (state, client, major, windowId, mask) =>
  send(state, client, request(major, XINPUT.XISelectEvents,
    [...u32(windowId), ...u16(1), ...u16(0), ...mask_entry(ALL_MASTER, mask)]))

const add_window = (state, client, parent, id, box, mapped = true) => {
  const record = create_window(state, client, parent, id, {
    x: box.x, y: box.y, width: box.width, height: box.height, borderWidth: 0,
    depth: 24, windowClass: 1, visual: state.screen.rootVisual, attributes: {},
  })
  record.mapped = mapped
  return record
}

const observer = (state) => {
  const client = create_client(state, 0, 'observer')
  client.setupDone = true
  return client
}

const select = (observerClient, window, mask = CROSS_MASK) => set_event_mask(window, observerClient, mask)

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
    root: v.getUint32(8, true),
    event: v.getUint32(12, true),
    child: v.getUint32(16, true),
    rootX: v.getInt16(20, true),
    rootY: v.getInt16(22, true),
    eventX: v.getInt16(24, true),
    eventY: v.getInt16(26, true),
    state: v.getUint16(28, true),
    mode: bytes[30],
    sameScreen: (bytes[31] & 1) !== 0,
    focus: (bytes[31] & 2) !== 0,
  }
}

const core_crossings = (client) => {
  const events = client.out.filter((bytes) => bytes[0] === EVENT.EnterNotify || bytes[0] === EVENT.LeaveNotify)
    .map(parse_crossing)
  client.out.length = 0
  return events
}

const parse_xi_crossing = (bytes) => {
  const v = view(bytes)
  return {
    type: bytes[0],
    evtype: v.getUint16(8, true),
    deviceid: v.getUint16(10, true),
    sourceid: v.getUint16(16, true),
    mode: bytes[18],
    detail: bytes[19],
    root: v.getUint32(20, true),
    event: v.getUint32(24, true),
    child: v.getUint32(28, true),
    rootX: Math.round(v.getInt32(32, true) / SLOT),
    rootY: Math.round(v.getInt32(36, true) / SLOT),
    eventX: Math.round(v.getInt32(40, true) / SLOT),
    eventY: Math.round(v.getInt32(44, true) / SLOT),
    sameScreen: bytes[48],
    focus: bytes[49],
    buttonsLen: v.getUint16(50, true),
    declared: v.getUint32(4, true),
    length: bytes.length,
  }
}

const xi_crossings = (client) => {
  const events = client.out.filter((bytes) => bytes[0] === 35
    && (view(bytes).getUint16(8, true) === XINPUT_EVENT.Enter || view(bytes).getUint16(8, true) === XINPUT_EVENT.Leave))
    .map(parse_xi_crossing)
  client.out.length = 0
  return events
}

const tree = () => {
  const { state, client } = open_client()
  const root = state.resources.get(state.screen.root)
  const parent = add_window(state, client, root, client.base | 0x100, { x: 100, y: 100, width: 300, height: 200 })
  const child = add_window(state, client, parent, client.base | 0x101, { x: 10, y: 20, width: 100, height: 80 })
  return { state, client, root, parent, child }
}

await test('moving from a parent into its child emits Leave Inferior then Enter Ancestor', () => {
  const { state, root, parent, child } = tree()
  place(state, 105, 105)
  const seen = observer(state)
  select(seen, parent)
  select(seen, child)

  motion(state, 120, 130)
  assert.deepEqual(core_crossings(seen), [
    {
      type: EVENT.LeaveNotify, detail: NOTIFY_DETAIL.Inferior, root: root.id, event: parent.id,
      child: child.id, rootX: 120, rootY: 130, eventX: 20, eventY: 30, state: 0,
      mode: NOTIFY_MODE.Normal, sameScreen: true, focus: false,
    },
    {
      type: EVENT.EnterNotify, detail: NOTIFY_DETAIL.Ancestor, root: root.id, event: child.id,
      child: 0, rootX: 120, rootY: 130, eventX: 10, eventY: 10, state: 0,
      mode: NOTIFY_MODE.Normal, sameScreen: true, focus: true,
    },
  ], 'parent loses the pointer with child set, child gains it with Ancestor')
})

await test('moving from a child back to its parent is the inverse crossing', () => {
  const { state, root, parent, child } = tree()
  place(state, 120, 130)
  const seen = observer(state)
  select(seen, parent)
  select(seen, child)

  motion(state, 105, 105)
  assert.deepEqual(core_crossings(seen), [
    {
      type: EVENT.LeaveNotify, detail: NOTIFY_DETAIL.Ancestor, root: root.id, event: child.id,
      child: 0, rootX: 105, rootY: 105, eventX: -5, eventY: -15, state: 0,
      mode: NOTIFY_MODE.Normal, sameScreen: true, focus: true,
    },
    {
      type: EVENT.EnterNotify, detail: NOTIFY_DETAIL.Inferior, root: root.id, event: parent.id,
      child: 0, rootX: 105, rootY: 105, eventX: 5, eventY: 5, state: 0,
      mode: NOTIFY_MODE.Normal, sameScreen: true, focus: true,
    },
  ], 'child leaves as Ancestor, parent enters as Inferior')
})

await test('moving between siblings gives Nonlinear crossings with no parent events', () => {
  const { state, client, parent } = tree()
  const left = add_window(state, client, parent, client.base | 0x102, { x: 10, y: 10, width: 50, height: 50 })
  const right = add_window(state, client, parent, client.base | 0x103, { x: 100, y: 10, width: 50, height: 50 })
  place(state, 120, 120)
  const seen = observer(state)
  select(seen, parent)
  select(seen, left)
  select(seen, right)

  motion(state, 210, 125)
  const events = core_crossings(seen)
  assert.equal(events.length, 2, 'only the two siblings cross')
  assert.equal(events[0].type, EVENT.LeaveNotify, 'the old sibling leaves first')
  assert.equal(events[0].event, left.id, 'the leave is on the old sibling')
  assert.equal(events[0].detail, NOTIFY_DETAIL.Nonlinear, 'sibling leave is Nonlinear')
  assert.equal(events[0].child, 0, 'sibling leave has no child')
  assert.equal(events[1].type, EVENT.EnterNotify, 'the new sibling enters second')
  assert.equal(events[1].event, right.id, 'the enter is on the new sibling')
  assert.equal(events[1].detail, NOTIFY_DETAIL.Nonlinear, 'sibling enter is Nonlinear')
  assert.equal(events[1].child, 0, 'sibling enter has no child')
  assert.ok(events.every((event) => event.event !== parent.id), 'the common parent sees nothing')
})

await test('intermediate windows receive Virtual events in order', () => {
  const { state, client, root } = tree()
  const grand = add_window(state, client, root, client.base | 0x110, { x: 50, y: 50, width: 400, height: 300 })
  const middle = add_window(state, client, grand, client.base | 0x111, { x: 20, y: 20, width: 200, height: 150 })
  const leaf = add_window(state, client, middle, client.base | 0x112, { x: 10, y: 10, width: 80, height: 60 })
  place(state, 55, 55)
  const seen = observer(state)
  select(seen, grand)
  select(seen, middle)
  select(seen, leaf)

  motion(state, 90, 90)
  const down = core_crossings(seen)
  assert.deepEqual(down.map((event) => [event.type, event.event, event.detail, event.child]), [
    [EVENT.LeaveNotify, grand.id, NOTIFY_DETAIL.Inferior, middle.id],
    [EVENT.EnterNotify, middle.id, NOTIFY_DETAIL.Virtual, leaf.id],
    [EVENT.EnterNotify, leaf.id, NOTIFY_DETAIL.Ancestor, 0],
  ], 'the middle window gets Virtual with child set to the leaf')

  motion(state, 55, 55)
  const up = core_crossings(seen)
  assert.deepEqual(up.map((event) => [event.type, event.event, event.detail, event.child]), [
    [EVENT.LeaveNotify, leaf.id, NOTIFY_DETAIL.Ancestor, 0],
    [EVENT.LeaveNotify, middle.id, NOTIFY_DETAIL.Virtual, leaf.id],
    [EVENT.EnterNotify, grand.id, NOTIFY_DETAIL.Inferior, 0],
  ], 'climbing back leaves virtual ancestors with their old child')
})

await test('only windows that selected EnterWindow or LeaveWindow receive crossings', () => {
  const { state, parent, child } = tree()
  place(state, 105, 105)
  const child_only = observer(state)
  const parent_only = observer(state)
  select(child_only, child)
  select(parent_only, parent)

  motion(state, 120, 130)
  assert.deepEqual(core_crossings(child_only).map((event) => [event.type, event.event]), [
    [EVENT.EnterNotify, child.id],
  ], 'the unselected parent sends no Leave')
  assert.deepEqual(core_crossings(parent_only).map((event) => [event.type, event.event]), [
    [EVENT.LeaveNotify, parent.id],
  ], 'the unselected child sends no Enter')
})

await test('the focus flag is true on focus ancestors and their inferiors only', () => {
  const { state, client, root, parent } = tree()
  const sibling = add_window(state, client, root, client.base | 0x120, { x: 500, y: 100, width: 100, height: 100 })
  state.input.keyboard.focus = parent.id
  place(state, 105, 105)
  const seen = observer(state)
  select(seen, parent)
  select(seen, sibling)

  motion(state, 120, 130)
  const inside = core_crossings(seen)
  assert.equal(inside.length, 1, 'only the parent crossing is selected')
  assert.equal(inside[0].event, parent.id, 'the focus window itself left')
  assert.equal(inside[0].focus, true, 'the focused window carries focus True')

  motion(state, 550, 150)
  const leaving = core_crossings(seen)
  assert.deepEqual(leaving.map((event) => [event.event, event.focus]), [
    [parent.id, true],
    [sibling.id, false],
  ], 'a window outside the focus subtree has focus False')
})

await test('XI2 crossings carry real Enter/Leave bodies per event window', () => {
  const { state, client, parent, child } = tree()
  const seen = observer(state)
  const major = major_of(state, client)
  place(state, 105, 105)
  select_xi(state, seen, major, parent.id, XI2_EVENT_MASK.Enter | XI2_EVENT_MASK.Leave)
  select_xi(state, seen, major, child.id, XI2_EVENT_MASK.Enter | XI2_EVENT_MASK.Leave)
  seen.out.length = 0

  motion(state, 120, 130)
  const events = xi_crossings(seen)
  assert.equal(events.length, 2, 'one Leave on the parent and one Enter on the child')
  assert.deepEqual(events.map((event) => [
    event.evtype, event.event, event.detail, event.child, event.mode, event.focus, event.eventX, event.eventY,
  ]), [
    [XINPUT_EVENT.Leave, parent.id, NOTIFY_DETAIL.Inferior, child.id, NOTIFY_MODE.Normal, 0, 20, 30],
    [XINPUT_EVENT.Enter, child.id, NOTIFY_DETAIL.Ancestor, 0, NOTIFY_MODE.Normal, 1, 10, 10],
  ], 'XI2 detail, child, focus and coordinates match the core crossing')
  assert.ok(events.every((event) => event.length === 76 && event.declared === 11), 'each XIEnterEvent is 76 bytes')
  assert.ok(events.every((event) => event.deviceid === 2 && event.sourceid === 4), 'master/slave pointer ids')
  assert.ok(events.every((event) => event.sameScreen === 1 && event.buttonsLen === 1), 'same screen and one button word')
})

await test('a parent selected for both XI2 masks gets only its own Leave', () => {
  const { state, client, parent } = tree()
  const seen = observer(state)
  const major = major_of(state, client)
  place(state, 105, 105)
  select_xi(state, seen, major, parent.id, XI2_EVENT_MASK.Enter | XI2_EVENT_MASK.Leave)
  seen.out.length = 0

  motion(state, 120, 130)
  const events = xi_crossings(seen)
  assert.equal(events.length, 1, 'no duplicate Enter is sent to the parent')
  assert.equal(events[0].evtype, XINPUT_EVENT.Leave, 'the one event is the Leave')
  assert.equal(events[0].event, parent.id, 'its event window is the parent')
  assert.equal(events[0].detail, NOTIFY_DETAIL.Inferior, 'the Leave is Inferior')
})

await test('XI2 grab and ungrab crossings carry Grab and Ungrab modes through the path', () => {
  const { state, client, root, parent, child } = tree()
  const seen = observer(state)
  const major = major_of(state, client)
  place(state, 120, 130)
  for (const window of [root, parent, child]) {
    select_xi(state, seen, major, window.id, XI2_EVENT_MASK.Enter | XI2_EVENT_MASK.Leave)
  }
  seen.out.length = 0

  send(state, client, request(CORE.GrabPointer, 0,
    [...u32(root.id), ...u16(0), 1, 1, ...u32(0), ...u32(0), ...u32(0)]))
  const grabbed = xi_crossings(seen)
  assert.deepEqual(grabbed.map((event) => [event.evtype, event.event, event.detail, event.mode]), [
    [XINPUT_EVENT.Leave, child.id, NOTIFY_DETAIL.Ancestor, NOTIFY_MODE.Grab],
    [XINPUT_EVENT.Leave, parent.id, NOTIFY_DETAIL.Virtual, NOTIFY_MODE.Grab],
    [XINPUT_EVENT.Enter, root.id, NOTIFY_DETAIL.Inferior, NOTIFY_MODE.Grab],
  ], 'the grab crosses from the deep child up to the grab window')

  send(state, client, request(CORE.UngrabPointer, 0, u32(0)))
  const released = xi_crossings(seen)
  assert.deepEqual(released.map((event) => [event.evtype, event.event, event.detail, event.mode]), [
    [XINPUT_EVENT.Leave, root.id, NOTIFY_DETAIL.Inferior, NOTIFY_MODE.Ungrab],
    [XINPUT_EVENT.Enter, parent.id, NOTIFY_DETAIL.Virtual, NOTIFY_MODE.Ungrab],
    [XINPUT_EVENT.Enter, child.id, NOTIFY_DETAIL.Ancestor, NOTIFY_MODE.Ungrab],
  ], 'ungrab walks back down to the physical pointer window')
})

await test('entering a window delivers Enter before motion and before a button press', () => {
  const { state, child } = tree()
  const seen = observer(state)
  select(seen, child, CROSS_MASK | EVENT_MASK.PointerMotion | EVENT_MASK.ButtonPress)
  place(state, 105, 105)
  seen.out.length = 0

  motion(state, 120, 130)
  const types = seen.out.map((bytes) => bytes[0])
  assert.deepEqual(types, [EVENT.EnterNotify, EVENT.MotionNotify], 'Enter precedes the motion that caused it')

  motion(state, 105, 105)
  seen.out.length = 0
  state.input.pointer.x = 125
  state.input.pointer.y = 135
  button(state, 1, true)
  const button_types = seen.out.map((bytes) => bytes[0])
  assert.deepEqual(button_types, [EVENT.EnterNotify, EVENT.ButtonPress], 'Enter precedes the button press')
  assert.equal(parse_crossing(seen.out[0]).state, 0, 'the crossing is emitted before the button becomes held')
})
