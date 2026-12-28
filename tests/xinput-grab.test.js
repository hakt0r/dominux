// xinput-grab — XI2 grab field mapping, masks, AllowEvents modes and
// device-targeted passive grabs.

import { assert, test } from 'test:runner'
import { ALLOW, CORE, ERROR } from 'rt:x11/server/protocol/opcodes.js'
import { XINPUT, XINPUT_EVENT } from 'rt:x11/server/protocol/xinput.js'
import { create_device } from '../src/backend/evdev_events.js'
import { attach_evdev } from '../src/server/devices.js'
import { allow_events, button, key, motion } from '../src/server/input.js'
import { grab_keyboard } from 'rt:x11/server/grabs.js'
import { receive } from '../src/server/connection.js'
import { open_client, request, send, u16, u32 } from './wire.js'

const MASTER_POINTER = 2
const MASTER_KEYBOARD = 3
const KEY_PRESS = 1 << 2
const KEY_RELEASE = 1 << 3
const BUTTON_PRESS = 1 << 4
const MOTION = 1 << 6
const XIAnyModifier = 0x80000000

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const named_body = (name) => {
  const bytes = [...new TextEncoder().encode(name)]
  return [...u16(bytes.length), ...u16(0), ...bytes]
}
const major_of = (state, client) =>
  send(state, client, request(CORE.QueryExtension, 0, named_body('XInputExtension'))).bytes[9]

const grab_body = (window, deviceid, { grabMode = 1, pairedMode = 1, ownerEvents = 0, mask = [] } = {}) => [
  ...u32(window),
  ...u32(0),
  ...u32(0),
  ...u16(deviceid),
  grabMode,
  pairedMode,
  ownerEvents,
  0,
  ...u16(mask.length),
  ...mask.flatMap(u32),
]

const allow_body = (deviceid, mode) => [...u32(0), ...u16(deviceid), mode, 0]

const passive_grab_body = (window, deviceid, { detail = 1, modifiers = [], mask = [BUTTON_PRESS] } = {}) => [
  ...u32(0),
  ...u32(window),
  ...u32(0),
  ...u32(detail),
  ...u16(deviceid),
  ...u16(modifiers.length),
  ...u16(mask.length),
  0,
  1,
  1,
  1,
  0,
  0,
  ...mask.flatMap(u32),
  ...modifiers.flatMap(u32),
]

const xi_events = (client, type) =>
  client.out.filter((bytes) => bytes[0] === 35 && view(bytes).getUint16(8, true) === type)

const attach_pointer = (state, name, key_cap = 0x110) =>
  attach_evdev(
    state,
    create_device({
      name,
      keyCodes: [],
      caps: { pointer: true, left: true, relative: true, buttonCount: 5 },
      keys: new Set([key_cap]),
    }),
  )

const scene = () => {
  const { state, client } = open_client()
  return { state, client, major: major_of(state, client) }
}

await test('XIGrabDevice preserves the keyboard grab and paired mode fields', () => {
  const { state, client, major } = scene()
  const reply = send(
    state,
    client,
    request(
      major,
      XINPUT.XIGrabDevice,
      grab_body(state.screen.root, MASTER_KEYBOARD, { grabMode: 0, pairedMode: 1, mask: [KEY_PRESS] }),
    ),
  ).bytes
  assert.equal(reply[0], 1, 'a reply')
  assert.equal(reply[8], 0, 'grab succeeded')
  const grab = state.input.grabs.keyboard
  assert.equal(grab.keyboardMode, 0, 'grab_mode is the keyboard mode')
  assert.equal(grab.pointerMode, 1, 'paired_device_mode is the paired pointer mode')
  assert.equal(grab.xiMask[0], KEY_PRESS, 'the event mask is stored')
  assert.equal(state.input.grabs.keyboardFrozen, true, 'a Sync grab freezes the keyboard')
})

await test('XIGrabDevice rejects an unknown window with BadWindow', () => {
  const { state, client, major } = scene()
  const reply = send(state, client, request(major, XINPUT.XIGrabDevice, grab_body(0xdead, MASTER_KEYBOARD))).bytes
  assert.equal(reply[0], 0, 'an Error packet')
  assert.equal(reply[1], ERROR.Window, 'BadWindow')
})

await test('SyncDevice thaws a frozen keyboard and delivers the queued key in XI2 format', () => {
  const { state, client, major } = scene()
  send(
    state,
    client,
    request(
      major,
      XINPUT.XIGrabDevice,
      grab_body(state.screen.root, MASTER_KEYBOARD, { grabMode: 0, pairedMode: 1, mask: [KEY_PRESS, KEY_RELEASE] }),
    ),
  )
  client.out.length = 0
  key(state, 40, true)
  assert.equal(client.out.length, 0, 'the Sync grab queues the key')
  receive(state, client, request(major, XINPUT.XIAllowEvents, allow_body(MASTER_KEYBOARD, 1)))
  const events = xi_events(client, XINPUT_EVENT.KeyPress)
  assert.equal(events.length, 1, 'the queued key was delivered after SyncDevice')
  assert.equal(view(events[0]).getUint32(16, true), 40, 'detail is the keycode')
  assert.equal(view(events[0]).getUint16(10, true), MASTER_KEYBOARD, 'deviceid is the master keyboard')
  assert.equal(state.input.grabs.keyboardFrozen, false, 'the keyboard thawed')
})

await test('AsyncPair thaws both devices without replaying a grabbed press', () => {
  const { state, client, major } = scene()
  send(
    state,
    client,
    request(
      major,
      XINPUT.XIGrabDevice,
      grab_body(state.screen.root, MASTER_POINTER, { grabMode: 0, pairedMode: 1, mask: [MOTION, BUTTON_PRESS] }),
    ),
  )
  send(
    state,
    client,
    request(
      major,
      XINPUT.XIGrabDevice,
      grab_body(state.screen.root, MASTER_KEYBOARD, { grabMode: 0, pairedMode: 1, mask: [KEY_PRESS] }),
    ),
  )
  client.out.length = 0
  motion(state, 150, 160)
  key(state, 40, true)
  assert.equal(client.out.length, 0, 'both devices are frozen')

  receive(state, client, request(major, XINPUT.XIAllowEvents, allow_body(MASTER_POINTER, 4)))
  assert.equal(xi_events(client, XINPUT_EVENT.Motion).length, 1, 'the queued motion is delivered')
  assert.equal(xi_events(client, XINPUT_EVENT.KeyPress).length, 1, 'the queued key is delivered')
  assert.equal(xi_events(client, XINPUT_EVENT.ButtonPress).length, 0, 'AsyncPair does not replay a button')
  assert.equal(state.input.grabs.frozen, false, 'the pointer thawed')
  assert.equal(state.input.grabs.keyboardFrozen, false, 'the keyboard thawed')
})

await test('SyncPair also thaws both frozen devices', () => {
  const { state, client, major } = scene()
  send(
    state,
    client,
    request(
      major,
      XINPUT.XIGrabDevice,
      grab_body(state.screen.root, MASTER_POINTER, { grabMode: 0, pairedMode: 1, mask: [MOTION] }),
    ),
  )
  send(
    state,
    client,
    request(
      major,
      XINPUT.XIGrabDevice,
      grab_body(state.screen.root, MASTER_KEYBOARD, { grabMode: 0, pairedMode: 1, mask: [KEY_PRESS] }),
    ),
  )
  client.out.length = 0
  motion(state, 140, 150)
  key(state, 40, true)
  receive(state, client, request(major, XINPUT.XIAllowEvents, allow_body(MASTER_POINTER, 5)))
  assert.equal(xi_events(client, XINPUT_EVENT.Motion).length, 1)
  assert.equal(xi_events(client, XINPUT_EVENT.KeyPress).length, 1)
})

await test('XIGrabDevice event mask controls XI2 delivery to the grab owner', () => {
  const { state, client, major } = scene()
  send(
    state,
    client,
    request(
      major,
      XINPUT.XIGrabDevice,
      grab_body(state.screen.root, MASTER_POINTER, { grabMode: 1, pairedMode: 1, mask: [BUTTON_PRESS] }),
    ),
  )
  client.out.length = 0
  button(state, 1, true)
  const events = xi_events(client, XINPUT_EVENT.ButtonPress)
  assert.equal(events.length, 1, 'the press matches the grab mask')
  assert.equal(view(events[0]).getUint32(16, true), 1, 'detail is button 1')
  client.out.length = 0
  button(state, 1, false)
  assert.equal(xi_events(client, XINPUT_EVENT.ButtonRelease).length, 0, 'ButtonRelease was not selected by the grab')
})

await test('a passive grab matches only its device and delivers XI2 format', () => {
  const { state, client, major } = scene()
  const first = attach_pointer(state, 'mouse-a')
  const second = attach_pointer(state, 'mouse-b')
  const reply = send(
    state,
    client,
    request(
      major,
      XINPUT.XIPassiveGrabDevice,
      passive_grab_body(state.screen.root, first.id, { modifiers: [XIAnyModifier] }),
    ),
  ).bytes
  assert.equal(reply[0], 1, 'the grab reply is a reply')
  client.out.length = 0

  button(state, 1, true, { deviceid: 2, sourceid: first.id, master: true })
  const events = xi_events(client, XINPUT_EVENT.ButtonPress)
  assert.equal(events.length, 1, 'the matching device triggered the passive grab')
  assert.equal(view(events[0]).getUint16(10, true), 2, 'deviceid is the master pointer')
  assert.equal(view(events[0]).getUint16(52, true), first.id, 'sourceid names the slave')
  assert.equal(view(events[0]).getUint32(16, true), 1, 'detail is button 1')
  button(state, 1, false, { deviceid: 2, sourceid: first.id, master: true })
  client.out.length = 0

  button(state, 1, true, { deviceid: 2, sourceid: second.id, master: true })
  assert.equal(xi_events(client, XINPUT_EVENT.ButtonPress).length, 0, 'another device does not match the grab')
  button(state, 1, false, { deviceid: 2, sourceid: second.id, master: true })
})

await test('core AllowEvents SyncKeyboard thaws a queued key event', () => {
  const { state, client } = scene()
  grab_keyboard(state, {
    client,
    window: state.screen.root,
    ownerEvents: false,
    pointerMode: 1,
    keyboardMode: 0,
    time: 0,
  })
  assert.equal(state.input.grabs.keyboardFrozen, true)
  client.out.length = 0
  key(state, 40, true)
  assert.equal(client.out.length, 0, 'the key is queued while frozen')
  allow_events(state, client, ALLOW.SyncKeyboard)
  const press = client.out.find((bytes) => bytes[0] === 2 && bytes[1] === 40)
  assert.ok(press !== undefined, 'the queued core key reached the grab owner after thaw')
})
