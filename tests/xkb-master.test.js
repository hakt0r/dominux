// xkb-master — XKB deviceSpec routing and per-master modifier, group, LED and
// repeat state over one shared keymap model.

import { assert, test } from 'test:runner'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { XINPUT, XINPUT_HIERARCHY } from 'rt:x11/server/protocol/xinput.js'
import { XKB, XKB_EVENT, XKB_EVENT_MASK } from 'rt:x11/server/protocol/xkb.js'
import { key } from '../src/server/input.js'
import { keyboard_mods } from '../src/server/input.js'
import { receive } from '../src/server/connection.js'
import { open_client, request, send, u16, u32 } from './wire.js'
import { de_model } from './fixtures/xkb-de.js'

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const named_body = (name) => {
  const bytes = [...new TextEncoder().encode(name)]
  return [...u16(bytes.length), ...u16(0), ...bytes]
}
const extension_major = (state, client, name) =>
  send(state, client, request(CORE.QueryExtension, 0, named_body(name))).bytes[9]

const hierarchy = (changes) => [...u16(changes.length), 0, 0, ...changes.flat()]
const add_master_body = (name) => {
  const bytes = [...new TextEncoder().encode(name)]
  const words = Math.ceil((8 + bytes.length) / 4)
  const padding = words * 4 - 8 - bytes.length
  return [
    ...u16(XINPUT_HIERARCHY.AddMaster),
    ...u16(words),
    ...u16(bytes.length),
    0,
    1,
    ...bytes,
    ...new Array(padding).fill(0),
  ]
}

const scene = () => {
  const { state, client } = open_client()
  state.keymapModel = de_model()
  const xi = extension_major(state, client, 'XInputExtension')
  const xkb = extension_major(state, client, 'XKEYBOARD')
  send(state, client, request(xi, XINPUT.XIChangeHierarchy, hierarchy([add_master_body('seat B')])))
  return { state, client, xkb, second: state.input.masters.get(6) }
}

const get_state = (state, client, xkb, device) =>
  send(state, client, request(xkb, XKB.GetState, [...u16(device), ...u16(0)])).bytes

const latch = (state, client, xkb, device, fields) => {
  const body = [
    ...u16(device),
    fields.affectModLocks ?? 0,
    fields.modLocks ?? 0,
    fields.lockGroup ? 1 : 0,
    fields.groupLock ?? 0,
    fields.affectModLatches ?? 0,
    fields.modLatches ?? 0,
    0,
    fields.latchGroup ? 1 : 0,
    ...u16(fields.groupLatch ?? 0),
  ]
  return send(state, client, request(xkb, XKB.LatchLockState, body))
}

const get_controls = (state, client, xkb, device) =>
  send(state, client, request(xkb, XKB.GetControls, [...u16(device), ...u16(0)])).bytes

const set_controls_body = (device, { enabled = true, delay = 500, interval = 25 } = {}) => {
  const bytes = new Uint8Array(96)
  const data = new DataView(bytes.buffer)
  data.setUint16(0, device, true)
  data.setUint32(20, 1, true)
  data.setUint32(24, enabled ? 1 : 0, true)
  data.setUint32(28, 1, true)
  data.setUint16(32, delay, true)
  data.setUint16(34, interval, true)
  return [...bytes]
}

const get_indicator_state = (state, client, xkb, device) =>
  send(state, client, request(xkb, XKB.GetIndicatorState, [...u16(device), ...u16(0)])).bytes

await test('modifier and lock state is per master while the core aliases stay intact', () => {
  const { state, client, xkb, second } = scene()
  key(state, 50, true, null, second)
  assert.equal(second.keyboard.shift, true, 'the second keyboard sees Shift')
  assert.equal(state.input.keyboard.shift, false, 'the core keyboard does not')
  assert.equal(keyboard_mods(state, second).effective & 0x01, 0x01)
  assert.equal(keyboard_mods(state).effective & 0x01, 0)
  key(state, 50, false, null, second)

  key(state, 66, true, null, second)
  key(state, 66, false, null, second)
  assert.equal(second.keyboard.lockedMods & 0x02, 0x02, 'Caps Lock locks the second keyboard')
  assert.equal(second.keyboard.leds, 0x01, 'the second keyboard LED mask follows')
  assert.equal(state.input.keyboard.lockedMods & 0x02, 0, 'the core keyboard stays unlocked')
  assert.equal(state.input.keyboard.leds, 0, 'the core LED mask stays clear')

  const secondState = get_state(state, client, xkb, 7)
  assert.equal(secondState[1], 7, 'GetState replies with the second keyboard id')
  assert.equal(secondState[11] & 0x02, 0x02, 'GetState reports the second locked mods')
  const coreState = get_state(state, client, xkb, 3)
  assert.equal(coreState[1], 3, 'GetState replies with the core keyboard id')
  assert.equal(coreState[11] & 0x02, 0, 'GetState reports core locked mods separately')
})

await test('LatchLockState targets the selected master keyboard', () => {
  const { state, client, xkb, second } = scene()
  const response = latch(state, client, xkb, 7, {
    affectModLocks: 0x05,
    modLocks: 0x05,
    lockGroup: true,
    groupLock: 1,
    affectModLatches: 0x02,
    modLatches: 0x02,
    latchGroup: true,
    groupLatch: 0,
  })
  assert.equal(response, null, 'the request succeeds')
  assert.equal(second.keyboard.lockedMods & 0x05, 0x05, 'the second keyboard locked mods changed')
  assert.equal(second.keyboard.latchedMods & 0x02, 0x02, 'the second keyboard latched mods changed')
  assert.equal(second.keyboard.group, 1, 'the second keyboard group changed')
  assert.equal(state.input.keyboard.lockedMods, 0, 'the core keyboard is untouched')
  assert.equal(state.input.keyboard.group, 0, 'the core group is untouched')

  const secondState = get_state(state, client, xkb, 7)
  assert.equal(secondState[11] & 0x05, 0x05)
  assert.equal(secondState[12], 1, 'GetState reports the second group')
  const coreState = get_state(state, client, xkb, 3)
  assert.equal(coreState[11], 0)
  assert.equal(coreState[12], 0)
})

await test('XKB controls and autorepeat settings are per master', () => {
  const { state, client, xkb, second } = scene()
  const body = set_controls_body(7, { enabled: false, delay: 300, interval: 50 })
  assert.equal(send(state, client, request(xkb, XKB.SetControls, body)), null)
  assert.equal(second.keyboard.repeatEnabled, false, 'autorepeat disabled on the second keyboard')
  assert.equal(second.keyboard.repeatDelay, 300)
  assert.equal(second.keyboard.repeatInterval, 50)
  assert.equal(second.keyboard.repeatRate, 20)
  assert.equal(state.input.keyboard.repeatEnabled, true, 'the core keyboard repeat is untouched')
  assert.equal(state.input.keyboard.repeatDelay, 660)

  const controls = get_controls(state, client, xkb, 7)
  assert.equal(controls[1], 7, 'GetControls replies with the second keyboard id')
  assert.equal(view(controls).getUint16(20, true), 300, 'GetControls reports the second delay')
  assert.equal(view(controls).getUint16(22, true), 50, 'GetControls reports the second interval')
})

await test('indicator state and named indicators are isolated per master', () => {
  const { state, client, xkb, second } = scene()
  key(state, 66, true, null, second)
  key(state, 66, false, null, second)
  const secondIndicators = get_indicator_state(state, client, xkb, 7)
  assert.equal(secondIndicators[1], 7)
  assert.equal(view(secondIndicators).getUint32(8, true) & 0x01, 0x01, 'Caps Lock is lit on the second keyboard')
  const coreIndicators = get_indicator_state(state, client, xkb, 3)
  assert.equal(view(coreIndicators).getUint32(8, true) & 0x01, 0, 'core indicators stay dark')

  const atom = view(send(state, client, request(CORE.InternAtom, 0, named_body('Caps Lock'))).bytes).getUint32(8, true)
  const body = [
    ...u16(7),
    ...u16(0),
    ...u16(0),
    ...u16(0),
    ...u32(atom),
    1,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    ...u16(0),
    ...u32(0),
  ]
  assert.equal(send(state, client, request(xkb, XKB.SetNamedIndicator, body)), null)
  const after = get_indicator_state(state, client, xkb, 7)
  assert.equal(view(after).getUint32(8, true) & 0x01, 0, 'the override turns the second Caps LED off')
  const coreAfter = get_indicator_state(state, client, xkb, 3)
  assert.equal(view(coreAfter).getUint32(8, true) & 0x01, 0, 'core remains unchanged')
})

await test('StateNotify events name the keyboard master that changed', () => {
  const { state, client, xkb, second } = scene()
  const select = [
    ...u16(7),
    ...u16(0x0fff),
    ...u16(0),
    ...u16(1 << 2),
    ...u16(0),
    ...u16(0),
  ]
  send(state, client, request(xkb, XKB.SelectEvents, select))
  client.out.length = 0
  key(state, 50, true, null, second)
  const event = client.out.find((bytes) => bytes[1] === XKB_EVENT.StateNotify)
  assert.ok(event !== undefined, 'a StateNotify was delivered')
  assert.equal(event[8], 7, 'the notify names the second keyboard')
})
