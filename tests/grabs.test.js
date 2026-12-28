// grabs — passive key grabs must reach the grabbing client before focus
// delivery, which is how a window manager sees its Mod4 bindings.

import { assert, test } from 'test:runner'
import { create_state, ROOT_WINDOW } from '../src/server/state.js'
import { CORE, EVENT_MASK, GRAB_STATUS, NOTIFY_DETAIL, NOTIFY_MODE } from 'rt:x11/server/protocol/opcodes.js'
import {
  active_keyboard,
  active_pointer,
  ANY_MODIFIER,
  grab_key,
  grab_keyboard,
  grab_pointer,
  ungrab_key,
  ungrab_keyboard,
  ungrab_pointer,
} from 'rt:x11/server/grabs.js'
import { button, key } from '../src/server/input.js'
import { create_client } from '../src/server/connection.js'
import { create_window } from 'rt:x11/server/windows.js'
import { open_client, request, send, u16, u32 } from './wire.js'

const MOD4 = 0x40
const KEY_D = 40

const client = () => ({ id: 2, closed: false, sequence: 7, little: true, out: [] })

const window_record = (state, id, parent, owner = 2) => {
  const record = {
    type: 'window',
    id,
    owner,
    parent,
    children: [],
    x: 0,
    y: 0,
    width: 16,
    height: 8,
    borderWidth: 0,
    depth: 24,
    class: 1,
    mapped: true,
    attributes: { eventMasks: new Map() },
  }
  state.resources.set(id, record)
  const record_parent = state.resources.get(parent)
  record_parent.children.push(id)
  return record
}

const setup = () => {
  const state = create_state({ width: 16, height: 8 })
  const holder = client()
  const focus = window_record(state, 0x200001, state.screen.root)
  state.input.keyboard.focus = focus.id
  window_record(state, 0x200002, state.screen.root)
  grab_key(state, { client: holder, window: state.screen.root, code: KEY_D, modifiers: MOD4 })
  state.input.keyboard.mod4 = true
  return { state, holder, focus }
}

const event_of = (bytes) => ({ type: bytes[0], keycode: bytes[1] })

await test('a grabbed mod-key reaches the grab client instead of the focus', () => {
  const { state, holder } = setup()
  key(state, KEY_D, true)
  assert.equal(holder.out.length, 1, 'the grabbing client saw the press')
  assert.deepEqual(event_of(holder.out[0]), { type: 2, keycode: KEY_D }, 'KeyPress for the bound key')
  key(state, KEY_D, false)
  assert.equal(holder.out.length, 2, 'the grabbing client saw the release')
  assert.deepEqual(event_of(holder.out[1]), { type: 3, keycode: KEY_D }, 'KeyRelease closes the grab')
  assert.equal(state.input.grabs.key, null, 'no grab stays active')
})

await test('an ungrabbed key does not reach any client', () => {
  const { state, holder } = setup()
  ungrab_key(state, { client: holder, window: state.screen.root, code: KEY_D, modifiers: ANY_MODIFIER })
  key(state, KEY_D, true)
  assert.equal(holder.out.length, 0, 'nothing was grabbed')
})

await test('Caps Lock and Num Lock do not break a grab', () => {
  const { state, holder } = setup()
  state.input.keyboard.lockedMods = 0x02 | 0x10
  key(state, KEY_D, true)
  assert.equal(holder.out.length, 1, 'the grab still matches with Lock and Mod2 set')
})

await test('a grab on an unrelated window does not activate', () => {
  const state = create_state({ width: 16, height: 8 })
  const holder = client()
  const focus = window_record(state, 0x200001, state.screen.root)
  state.input.keyboard.focus = focus.id
  const unrelated = window_record(state, 0x200003, state.screen.root)
  grab_key(state, { client: holder, window: unrelated.id, code: KEY_D, modifiers: MOD4 })
  state.input.keyboard.mod4 = true
  key(state, KEY_D, true)
  assert.equal(holder.out.length, 0, 'the grab window is not an ancestor of the focus')
})

const KEYS = EVENT_MASK.KeyPress | EVENT_MASK.KeyRelease
const BUTTONS = EVENT_MASK.ButtonPress | EVENT_MASK.ButtonRelease

const focused_clients = () => {
  const state = create_state({ width: 16, height: 8 })
  const focus_owner = client()
  const holder = { ...client(), id: 3 }
  state.clients.push(focus_owner, holder)
  const focus = window_record(state, 0x200001, state.screen.root, focus_owner.id)
  focus.attributes.eventMasks.set(focus_owner.id, KEYS | BUTTONS)
  state.input.keyboard.focus = focus.id
  return { state, focus_owner, holder, focus }
}

const hold_keyboard = (state, holder) =>
  grab_keyboard(state, {
    client: holder,
    window: state.screen.root,
    ownerEvents: false,
    pointerMode: 1,
    keyboardMode: 1,
    time: 0,
  })

const focus_notifications = (client) => {
  const events = client.out.map((bytes) => ({ type: bytes[0], detail: bytes[1], mode: bytes[8] }))
  client.out = []
  return events
}

await test('an active keyboard grab announces WhileGrabbed and Ungrab focus changes', () => {
  const { state, focus_owner, holder, focus } = focused_clients()
  focus.attributes.eventMasks.set(focus_owner.id, EVENT_MASK.FocusChange)
  hold_keyboard(state, holder)
  assert.deepEqual(focus_notifications(focus_owner), [
    { type: 10, detail: NOTIFY_DETAIL.Ancestor, mode: NOTIFY_MODE.WhileGrabbed },
  ], 'the focused window learns the grab took effect')
  ungrab_keyboard(state, { client: holder, time: 0 })
  assert.deepEqual(focus_notifications(focus_owner), [
    { type: 9, detail: NOTIFY_DETAIL.Ancestor, mode: NOTIFY_MODE.Ungrab },
    { type: 9, detail: NOTIFY_DETAIL.Nonlinear, mode: NOTIFY_MODE.Normal },
  ], 'Ungrab is followed by the regular FocusIn')
})

await test('an active keyboard grab captures a key that focus routing would deliver elsewhere', () => {
  const { state, focus_owner, holder } = focused_clients()
  assert.equal(hold_keyboard(state, holder), GRAB_STATUS.Success, 'the grab is installed')
  key(state, KEY_D, true)
  assert.deepEqual(event_of(holder.out[0]), { type: 2, keycode: KEY_D }, 'the grabbing client saw the press')
  assert.equal(focus_owner.out.length, 0, 'the focused client saw nothing')
  key(state, KEY_D, false)
  assert.deepEqual(event_of(holder.out[1]), { type: 3, keycode: KEY_D }, 'the grabbing client saw the release')
  assert.equal(focus_owner.out.length, 0, 'the focus still saw nothing')
})

await test('UngrabKeyboard restores ordinary focus routing', () => {
  const { state, focus_owner, holder } = focused_clients()
  hold_keyboard(state, holder)
  ungrab_keyboard(state, { client: holder, time: 0 })
  assert.equal(active_keyboard(state), null, 'the grab is gone')
  key(state, KEY_D, true)
  assert.equal(holder.out.length, 0, 'the former grab owner saw nothing')
  assert.deepEqual(event_of(focus_owner.out[0]), { type: 2, keycode: KEY_D }, 'the focus got the key')
})

await test("a disconnected client's active grab is dropped instead of freezing input", () => {
  const { state, focus_owner, holder } = focused_clients()
  hold_keyboard(state, holder)
  holder.closed = true
  key(state, KEY_D, true)
  assert.equal(active_keyboard(state), null, 'the dead grab was dropped')
  assert.equal(holder.out.length, 0, 'nobody was delivered to')
  assert.deepEqual(event_of(focus_owner.out[0]), { type: 2, keycode: KEY_D }, 'focus routing resumed')
})

await test('GrabKeyboard refuses an unmapped window and a future time', () => {
  const { state, holder } = focused_clients()
  const unmapped = window_record(state, 0x200002, state.screen.root, holder.id)
  unmapped.mapped = false
  const hidden = grab_keyboard(state, {
    client: holder,
    window: unmapped.id,
    ownerEvents: false,
    pointerMode: 1,
    keyboardMode: 1,
    time: 0,
  })
  assert.equal(hidden, GRAB_STATUS.NotViewable, 'an unviewable grab window is refused')
  const future = grab_keyboard(state, {
    client: holder,
    window: state.screen.root,
    ownerEvents: false,
    pointerMode: 1,
    keyboardMode: 1,
    time: (state.time + 60000) >>> 0,
  })
  assert.equal(future, GRAB_STATUS.InvalidTime, 'a time past the server clock is refused')
})

await test('an active pointer grab receives a button that focus routing would deliver elsewhere', () => {
  const { state, focus_owner, holder } = focused_clients()
  const status = grab_pointer(state, {
    client: holder,
    window: state.screen.root,
    ownerEvents: false,
    eventMask: BUTTONS,
    pointerMode: 1,
    keyboardMode: 1,
    confineTo: 0,
    cursor: 0,
    time: 0,
  })
  assert.equal(status, GRAB_STATUS.Success, 'the grab is installed')
  button(state, 1, true)
  assert.deepEqual(event_of(holder.out[0]), { type: 4, keycode: 1 }, 'the grabbing client saw the press')
  assert.equal(focus_owner.out.length, 0, 'the focused client saw nothing')
  ungrab_pointer(state, { client: holder, time: 0 })
  assert.equal(active_pointer(state), null, 'the grab is gone')
  button(state, 1, false)
  assert.deepEqual(event_of(focus_owner.out[0]), { type: 5, keycode: 1 }, 'the focus got the release')
})

const extra_client = (state) => {
  const extra = create_client(state, 0, 'extra')
  extra.setupDone = true
  return extra
}

const keyboard_body = (window, time) => [...u32(window), ...u32(time), 1, 1, 0, 0]

const keyboard_status = (state, client, window = ROOT_WINDOW, time = 0) =>
  send(state, client, request(CORE.GrabKeyboard, 0, keyboard_body(window, time))).bytes[1]

const ungrab_keyboard_request = (state, client) => send(state, client, request(CORE.UngrabKeyboard, 0, [...u32(0)]))

const grab_key_body = (key, modifiers = 0) => [
  ...u32(ROOT_WINDOW),
  ...u16(modifiers),
  key,
  1,
  1,
  0,
  0,
  0,
]

const grab_key_request = (state, client, key, modifiers = 0, ownerEvents = 0) =>
  send(state, client, request(CORE.GrabKey, ownerEvents, grab_key_body(key, modifiers)))

await test('GrabKey reads the key field, not owner-events', () => {
  const { state, client } = open_client()
  grab_key_request(state, client, KEY_D, MOD4, 0)
  const [grab] = state.input.grabs.keys
  assert.equal(grab.code, KEY_D, 'the keycode comes from the key field')
  assert.equal(grab.modifiers, MOD4, 'the modifier mask is read intact')
  grab_key_request(state, client, KEY_D, MOD4, 1)
  assert.equal(state.input.grabs.keys.at(-1).code, KEY_D, 'owner-events does not shift the keycode')
})

await test('GrabKeyboard replies Success, then AlreadyGrabbed to another client', () => {
  const { state, client } = open_client()
  const other = extra_client(state)
  assert.equal(keyboard_status(state, client), GRAB_STATUS.Success, 'the first grab wins')
  assert.equal(keyboard_status(state, other), GRAB_STATUS.AlreadyGrabbed, 'a second client is refused')
  ungrab_keyboard_request(state, other)
  assert.equal(keyboard_status(state, other), GRAB_STATUS.AlreadyGrabbed, 'only the owner may release')
  ungrab_keyboard_request(state, client)
  assert.equal(keyboard_status(state, other), GRAB_STATUS.Success, 'the next client may grab after the owner releases')
})

await test('GrabKeyboard rejects an unviewable window over the wire', () => {
  const { state, client } = open_client()
  const window = create_window(state, client, state.resources.get(ROOT_WINDOW), client.base | 1, {
    x: 0,
    y: 0,
    width: 4,
    height: 4,
    borderWidth: 0,
    depth: 24,
    windowClass: 1,
    visual: 0x21,
    attributes: {},
  })
  assert.equal(keyboard_status(state, client, window.id), GRAB_STATUS.NotViewable, 'unmapped windows cannot be grabbed')
})

const pointer_body = (window, time) => [
  ...u32(window),
  ...u16(EVENT_MASK.ButtonPress),
  1,
  1,
  ...u32(0),
  ...u32(0),
  ...u32(time),
]

const pointer_status = (state, client, time = 0) =>
  send(state, client, request(CORE.GrabPointer, 1, pointer_body(ROOT_WINDOW, time))).bytes[1]

await test('GrabPointer replies success and UngrabPointer only honours its owner', () => {
  const { state, client } = open_client()
  const other = extra_client(state)
  assert.equal(pointer_status(state, client), GRAB_STATUS.Success, 'the first pointer grab wins')
  assert.equal(pointer_status(state, other), GRAB_STATUS.AlreadyGrabbed, 'a second client is refused')
  send(state, other, request(CORE.UngrabPointer, 0, [...u32(0)]))
  assert.equal(pointer_status(state, other), GRAB_STATUS.AlreadyGrabbed, 'a non-owner cannot release it')
  send(state, client, request(CORE.UngrabPointer, 0, [...u32(0)]))
  assert.equal(pointer_status(state, other), GRAB_STATUS.Success, 'the owner released it')
})
