// xinput-passive — passive grabs accept XIAllDevices (0) and
// XIAllMasterDevices (1), and a passive ungrab matches them.

import { assert, test } from 'test:runner'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { XINPUT, XINPUT_ERROR } from 'rt:x11/server/protocol/xinput.js'
import { named_body, open_client, request, send, u16, u32 } from './wire.js'

const ALL_DEVICES = 0
const ALL_MASTER = 1
const XI_ANY_MODIFIER = 0x80000000

const major_of = (state, client) =>
  send(state, client, request(CORE.QueryExtension, 0, named_body('XInputExtension'))).bytes[9]

const grab_body = (window, deviceid, { detail = 1, modifiers = [], mask = [] } = {}) => [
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
  ...mask.flatMap((word) => u32(word)),
  ...modifiers.flatMap((word) => u32(word)),
]

const ungrab_body = (window, deviceid, { detail = 0, modifiers = [], grabType = 0 } = {}) => [
  ...u32(window),
  ...u32(detail),
  ...u16(deviceid),
  ...u16(modifiers.length),
  grabType,
  0,
  0,
  0,
  ...modifiers.flatMap((word) => u32(word)),
]

const scene = () => {
  const { state, client } = open_client()
  return { state, client, major: major_of(state, client), window: state.screen.root }
}

await test('XIPassiveGrabDevice accepts XIAllDevices and installs the grab', () => {
  const { state, client, major, window } = scene()
  const reply = send(
    state,
    client,
    request(major, XINPUT.XIPassiveGrabDevice, grab_body(window, ALL_DEVICES, { modifiers: [0] })),
  )
  assert.equal(reply.bytes[0], 1, 'a reply, not BadDevice')
  assert.equal(state.input.grabs.buttons.length, 1, 'the button grab is installed')
  assert.equal(state.input.grabs.buttons[0].code, 1, 'detail is the button')
})

await test('XIPassiveGrabDevice accepts XIAllMasterDevices', () => {
  const { state, client, major, window } = scene()
  const reply = send(
    state,
    client,
    request(major, XINPUT.XIPassiveGrabDevice, grab_body(window, ALL_MASTER, { detail: 3 })),
  )
  assert.equal(reply.bytes[0], 1, 'a reply, not BadDevice')
  assert.equal(state.input.grabs.buttons.length, 1, 'the grab is installed')
  assert.equal(state.input.grabs.buttons[0].code, 3, 'the requested button is grabbed')
})

await test('XIPassiveGrabDevice maps XIAnyModifier onto the core grab mask', () => {
  const { state, client, major, window } = scene()
  send(
    state,
    client,
    request(major, XINPUT.XIPassiveGrabDevice, grab_body(window, ALL_DEVICES, { modifiers: [XI_ANY_MODIFIER] })),
  )
  assert.equal(state.input.grabs.buttons[0].modifiers, 0x8000, 'XIAnyModifier becomes AnyModifier')
})

await test('XIPassiveGrabDevice rejects an unknown device with BadDevice', () => {
  const { state, client, major, window } = scene()
  const reply = send(state, client, request(major, XINPUT.XIPassiveGrabDevice, grab_body(window, 99)))
  const first = state.byName.get('XInputExtension').firstError
  assert.equal(reply.bytes[0], 0, 'an Error packet')
  assert.equal(reply.bytes[1], first + XINPUT_ERROR.BadDevice, 'BadDevice')
  assert.equal(state.input.grabs.buttons.length, 0, 'no grab was installed')
})

await test('XIPassiveUngrabDevice accepts XIAllDevices and removes the grab', () => {
  const { state, client, major, window } = scene()
  send(state, client, request(major, XINPUT.XIPassiveGrabDevice, grab_body(window, ALL_DEVICES, { modifiers: [0] })))
  assert.equal(state.input.grabs.buttons.length, 1)
  const reply = send(
    state,
    client,
    request(major, XINPUT.XIPassiveUngrabDevice, ungrab_body(window, ALL_DEVICES, { modifiers: [0] })),
  )
  assert.equal(reply, null, 'no error reply')
  assert.equal(state.input.grabs.buttons.length, 0, 'the grab is gone')
})

await test('XIPassiveUngrabDevice accepts XIAllMasterDevices', () => {
  const { state, client, major, window } = scene()
  send(
    state,
    client,
    request(major, XINPUT.XIPassiveGrabDevice, grab_body(window, ALL_MASTER, { detail: 2, modifiers: [0] })),
  )
  const reply = send(
    state,
    client,
    request(major, XINPUT.XIPassiveUngrabDevice, ungrab_body(window, ALL_MASTER, { detail: 2, modifiers: [0] })),
  )
  assert.equal(reply, null, 'no error reply')
  assert.equal(state.input.grabs.buttons.length, 0, 'the CoreDevices wildcard ungrabs')
})

await test('XIPassiveUngrabDevice rejects an unknown device', () => {
  const { state, client, major, window } = scene()
  const reply = send(state, client, request(major, XINPUT.XIPassiveUngrabDevice, ungrab_body(window, 77)))
  const first = state.byName.get('XInputExtension').firstError
  assert.equal(reply.bytes[0], 0, 'an Error packet')
  assert.equal(reply.bytes[1], first + XINPUT_ERROR.BadDevice, 'BadDevice')
})
