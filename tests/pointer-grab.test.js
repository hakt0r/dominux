// pointer-grab — an active pointer grab owns the button press, names the window
// under the pointer in `child`, and carries the grab cursor. xkill reads exactly
// that child field to decide which client to kill.

import { test, assert } from 'test:runner'
import { ROOT_WINDOW } from '../src/server/state.js'
import { ALLOW, CORE, EVENT, EVENT_MASK, GRAB_STATUS, NOTIFY_DETAIL, NOTIFY_MODE } from 'rt:x11/server/protocol/opcodes.js'
import { XTEST, XTEST_FAKE_INPUT } from 'rt:x11/server/protocol/xtest.js'
import { create_client, take_output } from '../src/server/connection.js'
import {
  ANY_MODIFIER,
  active_keyboard,
  active_pointer,
  grab_button,
  grab_key,
  grab_keyboard,
  pointer_frozen,
  release_client_grabs,
} from 'rt:x11/server/grabs.js'
import { allow_events, button, motion, sync_pointer_cursor, warp } from '../src/server/input.js'
import { set_event_mask } from 'rt:x11/server/windows.js'
import { named_body, open_client, request, send, u16, u32 } from './wire.js'

const BUTTONS = EVENT_MASK.ButtonPress | EVENT_MASK.ButtonRelease
const CURSOR_ID = 0x300001

const view_of = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const fields_of = (bytes) => {
  const view = view_of(bytes)
  return {
    type: bytes[0],
    detail: bytes[1],
    event: view.getUint32(12, true),
    child: view.getUint32(16, true),
    rootX: view.getInt16(20, true),
    eventX: view.getInt16(24, true),
  }
}

const add_window = (state, owner, id, { x = 100, y = 100, width = 200, height = 200 } = {}) => {
  const record = {
    type: 'window', id, owner: owner.id, parent: ROOT_WINDOW, children: [],
    x, y, width, height, borderWidth: 0, depth: 24, class: 1, mapped: true,
    attributes: { eventMasks: new Map(), cursor: 0, dontPropagate: 0 },
  }
  state.resources.set(id, record)
  state.resources.get(ROOT_WINDOW).children.push(id)
  return record
}

const scene = ({ mask = 0 } = {}) => {
  const { state, client } = open_client()
  const other = create_client(state, 0, 'target')
  other.setupDone = true
  const target = add_window(state, other, other.base | 5)
  if (mask !== 0) target.attributes.eventMasks.set(other.id, mask)
  state.input.pointer.x = 150
  state.input.pointer.y = 150
  return { state, client, other, target }
}

const grab_body = ({ cursor = 0, mode = 1, confineTo = 0, mask = BUTTONS }) => [
  ...u32(ROOT_WINDOW), ...u16(mask), mode, 1, ...u32(confineTo), ...u32(cursor), ...u32(0),
]

const grab_pointer_on_root = (state, client, { ownerEvents = 0, ...options } = {}) => {
  const reply = send(state, client, request(CORE.GrabPointer, ownerEvents, grab_body(options))).bytes
  assert.equal(reply[1], GRAB_STATUS.Success, 'the grab is installed')
}

const ungrab = (state, client) => send(state, client, request(CORE.UngrabPointer, 0, [...u32(0)]))

const attach_cursor = (state, client, sourceChar = 34) =>
  state.resources.set(CURSOR_ID, { type: 'cursor', id: CURSOR_ID, owner: client.id, kind: 'glyph', sourceChar })

const fake_input = (state, client, type, detail, x = 0, y = 0) => {
  const major = send(state, client, request(CORE.QueryExtension, 0, named_body('XTEST'))).bytes[9]
  const body = [type, detail, 0, 0, ...u32(0), ...u32(0), ...u32(0), ...u32(0), ...u16(x), ...u16(y), ...u32(0), ...u32(0)]
  const output = send(state, client, request(major, XTEST.FakeInput, body))
  return output === null ? null : output.bytes
}

const press = (state, client, x = 0, y = 0) =>
  fake_input(state, client, XTEST_FAKE_INPUT.ButtonPress, 1, x, y)

await test('a grabbed button press names the window under the pointer as its child', () => {
  const { state, client, target } = scene()
  grab_pointer_on_root(state, client)
  button(state, 1, true)
  assert.deepEqual(fields_of(client.out[0]), {
    type: 4, detail: 1, event: ROOT_WINDOW, child: target.id, rootX: 150, eventX: 150,
  }, 'the event is relative to the grab window and names the picked child')
  assert.equal(active_pointer(state).confineTo, 0, 'confine-to is recorded with the grab')
})

await test('owner-events false sends a foreign window press to the grab client', () => {
  const { state, client, other } = scene({ mask: BUTTONS })
  grab_pointer_on_root(state, client, { ownerEvents: 0 })
  button(state, 1, true)
  assert.equal(client.out.length, 1, 'the grabbing client saw the press')
  assert.equal(other.out.length, 0, 'the window owner saw nothing')
})

await test('owner-events true hands a press back to the grabbing client\'s own window', () => {
  const { state, client } = scene()
  const own = add_window(state, client, client.base | 9, { x: 0, y: 0 })
  own.attributes.eventMasks.set(client.id, BUTTONS)
  grab_pointer_on_root(state, client, { ownerEvents: 1 })
  state.input.pointer.x = 20
  state.input.pointer.y = 20
  button(state, 1, true)
  const fields = fields_of(client.out[0])
  assert.equal(fields.type, 4, 'the button press arrived')
  assert.equal(fields.event, own.id, 'delivery followed the window, not the grab')
  assert.equal(fields.child, 0, 'the event window is the deepest one')
})

await test('owner-events true still grabs a press over another client\'s window', () => {
  const { state, client, other } = scene({ mask: BUTTONS })
  grab_pointer_on_root(state, client, { ownerEvents: 1 })
  button(state, 1, true)
  assert.equal(fields_of(client.out[0]).event, ROOT_WINDOW, 'the grab window received it')
  assert.equal(other.out.length, 0, 'the foreign window owner saw nothing')
})

await test('an active grab receives motion relative to the grab window', () => {
  const { state, client, target } = scene()
  grab_pointer_on_root(state, client, { mask: BUTTONS | EVENT_MASK.PointerMotion })
  motion(state, 175, 160)
  assert.deepEqual(fields_of(client.out[0]), {
    type: 6, detail: 0, event: ROOT_WINDOW, child: target.id, rootX: 175, eventX: 175,
  }, 'motion follows the grab window, not the window under the pointer')
})

await test('an async grab over a frozen Sync grab thaws it and receives the drag', () => {
  const { state, client, target } = scene({ mask: BUTTONS })
  grab_button(state, {
    client, window: target.id, code: 1, modifiers: ANY_MODIFIER, eventMask: EVENT_MASK.ButtonPress,
    pointerMode: 0, keyboardMode: 1, confineTo: 0, cursor: 0, ownerEvents: 0,
  })
  button(state, 1, true)
  assert.equal(take_output(client).bytes[0], 4, 'the Sync passive grab owns the press')
  assert.equal(pointer_frozen(state), true, 'the Sync passive grab froze the pointer')
  grab_pointer_on_root(state, client, { mask: BUTTONS | EVENT_MASK.PointerMotion | EVENT_MASK.ButtonMotion })
  assert.equal(pointer_frozen(state), false, 'the async grab thaws the device')
  motion(state, 180, 170)
  button(state, 1, false)
  const types = client.out.map((packet) => packet[0])
  assert.deepEqual(types, [6, 5], 'the drag owner sees motion and release')
})

await test('the grab cursor is installed and the window cursor restored on ungrab', () => {
  const { state, client } = scene()
  attach_cursor(state, client)
  grab_pointer_on_root(state, client, { cursor: CURSOR_ID })
  assert.equal(state.pointerCursor, CURSOR_ID, 'the grab cursor reached the backend path')
  assert.equal(state.cursor.name, 'crosshair', 'xkill\'s font cursor shape was applied')
  ungrab(state, client)
  assert.equal(state.pointerCursor, 0, 'the pointer is back on the window cursor')
  assert.equal(state.cursor.name, 'default', 'the previous cursor was restored')
})

await test('a closed grab client releases the grab and its cursor', () => {
  const { state, client } = scene()
  attach_cursor(state, client, 152)
  grab_pointer_on_root(state, client, { cursor: CURSOR_ID })
  grab_keyboard(state, { client, window: ROOT_WINDOW, ownerEvents: 0, pointerMode: 1, keyboardMode: 1, time: 0 })
  grab_key(state, { client, window: ROOT_WINDOW, code: 40, modifiers: 0 })
  client.closed = true
  release_client_grabs(state, client)
  sync_pointer_cursor(state)
  assert.equal(active_pointer(state), null, 'the pointer grab is gone')
  assert.equal(active_keyboard(state), null, 'the keyboard grab is gone')
  assert.equal(state.input.grabs.keys.length, 0, 'the passive key grab is gone')
  assert.equal(state.cursor.name, 'default', 'the pointer cursor is restored')
})

await test('ChangeActivePointerGrab with a None cursor keeps the installed grab cursor', () => {
  const { state, client } = scene()
  attach_cursor(state, client)
  grab_pointer_on_root(state, client, { cursor: CURSOR_ID })
  const body = [...u32(0), ...u32(0), ...u16(BUTTONS), 0, 0]
  send(state, client, request(CORE.ChangeActivePointerGrab, 0, body))
  assert.equal(state.pointerCursor, CURSOR_ID, 'None does not clear the grab cursor')
  assert.equal(state.cursor.name, 'crosshair', 'the crosshair stays installed')
})

await test('a Sync-mode grab is thawed by AllowEvents and still delivers the press', () => {
  const { state, client } = scene()
  grab_pointer_on_root(state, client, { mode: 0 })
  send(state, client, request(CORE.AllowEvents, 1, [...u32(0)]))
  assert.equal(state.lastError, null, 'SyncPointer is accepted')
  button(state, 1, true)
  assert.equal(fields_of(client.out[0]).type, 4, 'the press is delivered')
})

await test('XTest FakeInput and a real button press agree field for field', () => {
  const injected = scene()
  grab_pointer_on_root(injected.state, injected.client)
  fake_input(injected.state, injected.client, XTEST_FAKE_INPUT.MotionNotify, 0, 150, 150)
  const injectedPress = press(injected.state, injected.client)
  const real = scene()
  grab_pointer_on_root(real.state, real.client)
  button(real.state, 1, true)
  assert.deepEqual(fields_of(injectedPress), fields_of(take_output(real.client).bytes), 'both paths report one press')
})

await test('the picked child and QueryTree agree, so a frame walk reaches the real client', () => {
  const { state, client, other, target } = scene()
  const wm = create_client(state, 0, 'wm')
  const frame = add_window(state, wm, wm.base | 7, { x: 100, y: 100 })
  frame.children.push(target.id)
  target.parent = frame.id
  target.x = 0
  target.y = 0
  grab_pointer_on_root(state, client, { mode: 0 })
  allow_events(state, client, ALLOW.SyncPointer)
  fake_input(state, client, XTEST_FAKE_INPUT.MotionNotify, 0, 150, 150)
  const picked = fields_of(press(state, client)).child
  assert.equal(picked, frame.id, 'the press names the frame, the immediate child of root')
  const pointer = view_of(send(state, client, request(CORE.QueryPointer, 0, [...u32(ROOT_WINDOW)])).bytes)
  assert.equal(pointer.getUint32(12, true), frame.id, 'QueryPointer agrees with the event child')
  const tree = view_of(send(state, client, request(CORE.QueryTree, 0, [...u32(picked)])).bytes)
  assert.equal(tree.getUint32(8, true), ROOT_WINDOW, 'the frame root is the screen root')
  assert.equal(tree.getUint32(12, true), ROOT_WINDOW, 'the frame parent is the screen root')
  assert.equal(tree.getUint32(32, true), target.id, 'the frame lists the client window')
  send(state, client, request(CORE.KillClient, 0, [...u32(target.id)]))
  assert.equal(other.closed, true, 'the client window resolves to its owner')
  assert.equal(wm.closed, false, 'the window manager survives')
})

const crossing_mask = EVENT_MASK.EnterWindow | EVENT_MASK.LeaveWindow

const add_observer = (state) => {
  const observer = create_client(state, 0, 'observer')
  observer.setupDone = true
  return observer
}

const crossing_of = (bytes) => {
  const view = view_of(bytes)
  return {
    type: bytes[0],
    detail: bytes[1],
    event: view.getUint32(12, true),
    child: view.getUint32(16, true),
    mode: bytes[30],
  }
}

const crossings = (client) => {
  const events = client.out.filter((bytes) => bytes[0] === EVENT.EnterNotify || bytes[0] === EVENT.LeaveNotify)
    .map(crossing_of)
  client.out.length = 0
  return events
}

const place = (state, x, y) => {
  state.input.pointer.x = x
  state.input.pointer.y = y
  state.hooks.input.sync_pointer_focus(state)
}

await test('grab and ungrab emit Grab and Ungrab crossings and suppress physical ones', () => {
  const { state, client, other, target } = scene()
  const outside = add_window(state, other, other.base | 6, { x: 400, y: 100 })
  const observer = add_observer(state)
  place(state, 150, 150)
  for (const window of [state.resources.get(ROOT_WINDOW), target, outside]) {
    set_event_mask(window, observer, crossing_mask)
  }
  observer.out.length = 0

  grab_pointer_on_root(state, client)
  assert.deepEqual(crossings(observer), [
    { type: EVENT.LeaveNotify, detail: NOTIFY_DETAIL.Ancestor, event: target.id, child: 0, mode: NOTIFY_MODE.Grab },
    { type: EVENT.EnterNotify, detail: NOTIFY_DETAIL.Inferior, event: ROOT_WINDOW, child: 0, mode: NOTIFY_MODE.Grab },
  ], 'the grab warps logically from the target to the grab window')
  assert.equal(state.input.pointer.window, ROOT_WINDOW, 'the tracked pointer window becomes the grab window')

  motion(state, 450, 150)
  assert.deepEqual(crossings(observer), [], 'motion over another window while grabbed emits no crossing')
  assert.equal(state.input.pointer.window, ROOT_WINDOW, 'the grab keeps the logical pointer window')

  ungrab(state, client)
  assert.deepEqual(crossings(observer), [
    { type: EVENT.LeaveNotify, detail: NOTIFY_DETAIL.Inferior, event: ROOT_WINDOW, child: outside.id, mode: NOTIFY_MODE.Ungrab },
    { type: EVENT.EnterNotify, detail: NOTIFY_DETAIL.Ancestor, event: outside.id, child: 0, mode: NOTIFY_MODE.Ungrab },
  ], 'ungrab restores the physical window with Ungrab crossings')
  assert.equal(state.input.pointer.window, outside.id, 'the tracked pointer returns to the physical window')
})

await test('releasing a closed client grab emits Ungrab crossings back to the physical window', () => {
  const { state, client, target } = scene()
  const observer = add_observer(state)
  place(state, 150, 150)
  set_event_mask(state.resources.get(ROOT_WINDOW), observer, crossing_mask)
  set_event_mask(target, observer, crossing_mask)
  observer.out.length = 0
  grab_pointer_on_root(state, client)
  observer.out.length = 0

  client.closed = true
  release_client_grabs(state, client)
  assert.deepEqual(crossings(observer), [
    { type: EVENT.LeaveNotify, detail: NOTIFY_DETAIL.Inferior, event: ROOT_WINDOW, child: target.id, mode: NOTIFY_MODE.Ungrab },
    { type: EVENT.EnterNotify, detail: NOTIFY_DETAIL.Ancestor, event: target.id, child: 0, mode: NOTIFY_MODE.Ungrab },
  ], 'client teardown restores the target with Ungrab mode')
})

await test('an active pointer grab confines motion and warp to the confineTo content rect', () => {
  const { state, client, other } = scene()
  const confine = add_window(state, other, other.base | 7, { x: 320, y: 320, width: 40, height: 30 })
  grab_pointer_on_root(state, client, { confineTo: confine.id })
  assert.deepEqual([state.input.pointer.x, state.input.pointer.y], [320, 320], 'activation warps the pointer into the confine rect')

  motion(state, 500, 500)
  assert.deepEqual([state.input.pointer.x, state.input.pointer.y], [359, 349], 'motion clamps to the far corner')
  motion(state, 100, 100)
  assert.deepEqual([state.input.pointer.x, state.input.pointer.y], [320, 320], 'motion clamps to the near corner')
  warp(state, 10, 10)
  assert.deepEqual([state.input.pointer.x, state.input.pointer.y], [320, 320], 'warp clamps to the same content rect')
})

await test('a grabbed pointer follows ButtonNMotion selection while a button is held', () => {
  const { state, client } = scene()
  grab_pointer_on_root(state, client, { mask: EVENT_MASK.PointerMotion })
  motion(state, 160, 150)
  assert.equal(client.out.filter((bytes) => bytes[0] === 6).length, 1, 'buttonless motion matches PointerMotion')
  client.out.length = 0

  button(state, 1, true)
  client.out.length = 0
  motion(state, 170, 150)
  assert.equal(client.out.filter((bytes) => bytes[0] === 6).length, 0, 'PointerMotion alone does not receive held-button motion')

  send(state, client, request(CORE.ChangeActivePointerGrab, 0,
    [...u32(0), ...u32(0), ...u16(EVENT_MASK.Button1Motion), 0, 0]))
  motion(state, 180, 150)
  assert.equal(client.out.filter((bytes) => bytes[0] === 6).length, 1, 'Button1Motion receives motion while button 1 is held')
})

await test('an interactive xkill-style pick kills the client owning the picked window', () => {
  const { state, client, other, target } = scene()
  grab_pointer_on_root(state, client, { mode: 0 })
  allow_events(state, client, ALLOW.SyncPointer)
  fake_input(state, client, XTEST_FAKE_INPUT.MotionNotify, 0, 150, 150)
  const picked = fields_of(press(state, client)).child
  assert.equal(picked, target.id, 'the press names the window under the pointer')
  fake_input(state, client, XTEST_FAKE_INPUT.ButtonRelease, 1)
  send(state, client, request(CORE.KillClient, 0, [...u32(picked)]))
  assert.equal(other.closed, true, 'KillClient resolved the picked window to its owner')
  assert.equal(client.closed, false, 'the killer survives')
})
