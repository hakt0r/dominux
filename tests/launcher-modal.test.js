// launcher-modal — the launcher's active keyboard and pointer grab must keep
// both devices even after the pointer leaves the launcher window, install the
// grab cursor, ignore foreign ungrab attempts, and restore the cursor on ungrab.

import { assert, test } from 'test:runner'
import { CORE, EVENT_MASK, GRAB_STATUS } from 'rt:x11/server/protocol/opcodes.js'
import { active_keyboard, active_pointer } from 'rt:x11/server/grabs.js'
import { button, key, motion } from '../src/server/input.js'

import { request, send, u16, u32 } from './wire.js'
import { add_window, attach_cursor, CURSOR_ID, scene } from './pointer-grab-helpers.js'

const KEYS = EVENT_MASK.KeyPress | EVENT_MASK.KeyRelease
const BUTTONS = EVENT_MASK.ButtonPress | EVENT_MASK.ButtonRelease
const MOTION = EVENT_MASK.PointerMotion
const keyboard_body = (window) => [...u32(window), ...u32(0), 1, 1, 0, 0]
const pointer_body = (window, cursor) => [
  ...u32(window), ...u16(BUTTONS | MOTION), 1, 1, ...u32(0), ...u32(cursor), ...u32(0),
]
const types_of = (client) => client.out.map((packet) => packet[0])

const modal_scene = () => {
  const { state, client, other, target } = scene({ mask: KEYS | BUTTONS })
  const launcher = add_window(state, client, client.base | 0x200, { x: 100, y: 100, width: 200, height: 200 })
  launcher.attributes.eventMasks.set(client.id, KEYS | BUTTONS)
  state.input.pointer.x = 150
  state.input.pointer.y = 150
  state.hooks.input.sync_pointer_focus(state)
  state.input.keyboard.focus = target.id
  attach_cursor(state, client)
  const keyboard = send(state, client, request(CORE.GrabKeyboard, 0, keyboard_body(launcher.id))).bytes
  const pointer = send(state, client, request(CORE.GrabPointer, 0, pointer_body(launcher.id, CURSOR_ID))).bytes
  assert.equal(keyboard[1], GRAB_STATUS.Success, 'the launcher grabs the keyboard')
  assert.equal(pointer[1], GRAB_STATUS.Success, 'the launcher grabs the pointer')
  client.out.length = 0
  other.out.length = 0
  return { state, client, other, launcher, target }
}

test('moving the pointer outside keeps keys and clicks with the launcher', () => {
  const { state, client, other } = modal_scene()
  motion(state, 500, 500)
  key(state, 40, true)
  button(state, 1, true)
  const seen = types_of(client), foreign = types_of(other)
  assert.ok(seen.includes(2), 'the launcher received the key press after the pointer left')
  assert.ok(seen.includes(4), 'the launcher received the button press after the pointer left')
  assert.equal(foreign.includes(2), false, 'the focused window received no key')
  assert.equal(foreign.includes(4), false, 'the window under the pointer received no click')
  assert.equal(active_keyboard(state).client, client, 'the keyboard grab spans the visible lifetime')
  assert.equal(active_pointer(state).client, client, 'the pointer grab spans the visible lifetime')
})

test('the grab cursor is installed while modal and the previous cursor is restored on ungrab', () => {
  const { state, client } = modal_scene()
  assert.equal(state.pointerCursor, CURSOR_ID)
  assert.equal(state.cursor.name, 'crosshair')
  send(state, client, request(CORE.UngrabPointer, 0, u32(0)))
  assert.equal(active_pointer(state), null)
  assert.equal(state.pointerCursor, 0, 'the window cursor is back')
  assert.equal(state.cursor.name, 'default', 'the blank/grab cursor was released')
})

test('a foreign ungrab or second grab cannot drop the launcher modal seat', () => {
  const { state, client, other, launcher } = modal_scene()
  send(state, other, request(CORE.UngrabKeyboard, 0, u32(0)))
  send(state, other, request(CORE.UngrabPointer, 0, u32(0)))
  assert.equal(active_keyboard(state).client, client)
  assert.equal(active_pointer(state).client, client)
  const refused = send(state, other, request(CORE.GrabKeyboard, 0, keyboard_body(launcher.id))).bytes
  assert.equal(refused[1], GRAB_STATUS.AlreadyGrabbed)
  send(state, client, request(CORE.UngrabKeyboard, 0, u32(0)))
  send(state, client, request(CORE.UngrabPointer, 0, u32(0)))
  assert.equal(active_keyboard(state), null)
  assert.equal(active_pointer(state), null)
})
