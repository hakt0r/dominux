// pointer-grab — an active pointer grab owns the button press, names the window
// under the pointer in `child`, and carries the grab cursor. xkill reads exactly
// that child field to decide which client to kill.

import { assert, test } from 'test:runner'
import { ROOT_WINDOW } from '../src/server/state.js'
import { CORE, EVENT_MASK } from 'rt:x11/server/protocol/opcodes.js'
import { XTEST_FAKE_INPUT } from 'rt:x11/server/protocol/xtest.js'
import { take_output } from '../src/server/connection.js'
import {
  active_keyboard,
  active_pointer,
  ANY_MODIFIER,
  grab_button,
  grab_key,
  grab_keyboard,
  pointer_frozen,
  release_client_grabs,
} from 'rt:x11/server/grabs.js'
import { button, motion, sync_pointer_cursor } from '../src/server/input.js'
import { request, send, u16, u32 } from './wire.js'
import {
  add_window,
  attach_cursor,
  BUTTONS,
  CURSOR_ID,
  fake_input,
  fields_of,
  grab_pointer_on_root,
  press,
  scene,
  ungrab,
} from './pointer-grab-helpers.js'

await test('a grabbed button press names the window under the pointer as its child', () => {
  const { state, client, target } = scene()
  grab_pointer_on_root(state, client)
  button(state, 1, true)
  assert.deepEqual(fields_of(client.out[0]), {
    type: 4,
    detail: 1,
    event: ROOT_WINDOW,
    child: target.id,
    rootX: 150,
    eventX: 150,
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

await test("owner-events true hands a press back to the grabbing client's own window", () => {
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

await test("owner-events true still grabs a press over another client's window", () => {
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
    type: 6,
    detail: 0,
    event: ROOT_WINDOW,
    child: target.id,
    rootX: 175,
    eventX: 175,
  }, 'motion follows the grab window, not the window under the pointer')
})

await test('an async grab over a frozen Sync grab thaws it and receives the drag', () => {
  const { state, client, target } = scene({ mask: BUTTONS })
  grab_button(state, {
    client,
    window: target.id,
    code: 1,
    modifiers: ANY_MODIFIER,
    eventMask: EVENT_MASK.ButtonPress,
    pointerMode: 0,
    keyboardMode: 1,
    confineTo: 0,
    cursor: 0,
    ownerEvents: 0,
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
  assert.equal(state.cursor.name, 'crosshair', "xkill's font cursor shape was applied")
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
