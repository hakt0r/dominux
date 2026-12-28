import { assert, test } from 'test:runner'
import { reader } from 'rt:x11/server/protocol/reader.js'
import { writer } from 'rt:x11/server/protocol/writer.js'
import { make_ctx } from 'rt:x11/server/ctx.js'
import { XKB, XKB_EVENT, XKB_EVENT_MASK, XKB_MAP_COMPONENT } from 'rt:x11/server/protocol/xkb.js'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { KEYBOARD_HANDLERS } from 'rt:x11/server/core/keyboard.js'
import { create_state } from '../src/server/state.js'
import { key } from '../src/server/input.js'
import { de_state, request, the_client, view_of } from './xkb-wire-more-helpers.js'

await test('XKB SetMap parses key types and preserve masks', () => {
  const state = de_state()
  const model = state.keymapModel
  const typeIndex = model.keys.get(47).kt[0]
  const w = writer({ little: true })
  const present = XKB_MAP_COMPONENT.KeyTypes
  w.u16(3).u16(present).u16(0)
  w.u8(8).u8(255).u8(typeIndex).u8(1)
  w.u8(0).u8(0).u16(0)
  w.u8(0).u8(0).u16(0)
  w.u8(0).u8(0).u8(0).u8(0)
  w.u8(0).u8(0).u8(0).u8(0)
  w.u8(0).u8(0).u8(0).u8(0)
  w.u16(0)
  w.u8(0x01).u8(0x01).u16(0).u8(2).u8(1).u8(1).u8(0)
  w.u8(1).u8(0x01).u16(0)
  w.u8(0x01).u8(0x01).u16(0)
  const { reply } = request(state, XKB.SetMap, w.finish())
  assert.equal(reply, null)
  const type = model.types[typeIndex]
  assert.equal(type.levels, 2)
  assert.deepEqual(type.entries, [{ active: 1, mask: 0x01, level: 1, realMods: 0x01, vmods: 0 }])
  assert.deepEqual(type.preserve[1], { mask: 0x01, realMods: 0x01, vmods: 0 })
})

await test('XKB GetControls reports model groups and SetControls changes repeat', () => {
  const state = de_state()
  const controls = request(state, XKB.GetControls, []).reply
  assert.equal(controls.length, 92)
  assert.equal(controls[9], 2, 'two keyboard groups')
  assert.equal(view_of(controls).getUint16(20, true), 660)
  assert.equal(view_of(controls).getUint32(56, true) & 1, 1, 'repeat enabled')
  const w = writer({ little: true })
  for (let index = 0; index < 96; index++) w.u8(0)
  const body = w.finish()
  const view = new DataView(body.buffer)
  view.setUint16(0, 3, true)
  view.setUint32(20, 1, true)
  view.setUint32(24, 0, true)
  view.setUint32(28, 1, true)
  view.setUint16(32, 500, true)
  view.setUint16(34, 25, true)
  assert.equal(request(state, XKB.SetControls, body).reply, null)
  assert.equal(state.input.keyboard.repeatEnabled, false)
  assert.equal(state.input.keyboard.repeatDelay, 500)
  assert.equal(state.input.keyboard.repeatInterval, 25)
  assert.equal(state.input.keyboard.repeatRate, 40)
})

await test('XKB GetDeviceInfo stays 32 bytes and PerClientFlags stores auto-repeat', () => {
  const state = de_state()
  const info = request(state, XKB.GetDeviceInfo, new Array(12).fill(0)).reply
  assert.equal(info.length, 32)
  assert.equal(info[0], 1)
  assert.equal(info[1], 3)
  assert.equal(view_of(info).getUint16(14, true), 3, 'three indicator feedbacks')
  assert.equal(info[20], 5, 'five buttons')
  assert.equal(info[21], 1, 'has own state')
  const flags = writer({ little: true }).u16(3).u16(0).u32(0x1f).u32(1).u32(0).u32(0).u32(0).finish()
  const client = the_client(7)
  const reply = request(state, XKB.PerClientFlags, flags, client).reply
  assert.equal(view_of(reply).getUint32(12, true), 1, 'detectable auto-repeat applied')
  assert.equal(state.xkbPerClient.get(7), 1)
})

await test('XKB indicator state and named indicator requests track lock state', () => {
  const state = de_state()
  state.input.keyboard.lockedMods = 0x02 | 0x10
  const stateReply = request(state, XKB.GetIndicatorState, new Array(4).fill(0)).reply
  assert.equal(stateReply.length, 32)
  assert.equal(view_of(stateReply).getUint32(8, true), 0x03, 'Caps Lock and Num Lock on')
  const atom = state.atoms.intern('Caps Lock')
  const getBody = writer({ little: true }).u16(3).u16(0).u16(0).u16(0).u32(atom).finish()
  const named = request(state, XKB.GetNamedIndicator, getBody).reply
  assert.equal(named.length, 32)
  assert.equal(view_of(named).getUint32(8, true), atom)
  assert.equal(named[12], 1, 'found')
  assert.equal(named[13], 1, 'on')
  assert.equal(named[15], 0, 'indicator zero')
  assert.equal(named[28], 1, 'supported')
  const setBody = writer({ little: true })
    .u16(3).u16(0).u16(0).u16(0).u32(atom)
    .u8(1).u8(0).u8(0).u8(0).u8(0).u8(0).u8(0).u8(0).u8(0).u8(0)
    .u16(0).u32(0).finish()
  assert.equal(request(state, XKB.SetNamedIndicator, setBody).reply, null)
  const after = request(state, XKB.GetIndicatorState, new Array(4).fill(0)).reply
  assert.equal(view_of(after).getUint32(8, true), 0x02, 'Caps Lock turned off, Num Lock untouched')
})

await test('core GetKeyboardMapping serves four-level German symbols from the model', () => {
  const state = de_state()
  const client = the_client()
  const ctx = make_ctx(state, client, {
    opcode: CORE.GetKeyboardMapping,
    data: 0,
    seq: 1,
    r: reader(Uint8Array.from([47, 1, 0, 0]), true),
  })
  const reply = KEYBOARD_HANDLERS[CORE.GetKeyboardMapping](ctx)
  const view = view_of(reply)
  assert.equal(reply[1], 4, 'keysyms per keycode')
  assert.equal(view.getUint32(32, true), 0xf6)
  assert.equal(view.getUint32(36, true), 0xd6)
  assert.equal(view.getUint32(40, true), 0xfe57)
  assert.equal(view.getUint32(44, true), 0xfe58)
})

await test('ChangeKeyboardControl parses CARD32 LED, bell and auto-repeat slots', () => {
  const state = create_state()
  const client = the_client()
  const call = (body) =>
    KEYBOARD_HANDLERS[CORE.ChangeKeyboardControl](make_ctx(state, client, {
      opcode: CORE.ChangeKeyboardControl,
      data: 0,
      seq: 1,
      r: reader(body, true),
    }))
  const led = writer({ little: true }).u32(0x30).u32(3).u32(1).finish()
  assert.equal(call(led), null)
  assert.equal(state.input.keyboard.leds, 3)
  const off = writer({ little: true }).u32(0x30).u32(3).u32(0).finish()
  call(off)
  assert.equal(state.input.keyboard.leds, 0)
  const bell = writer({ little: true }).u32(0x8e).u32(70).u32(500).u32(50).u32(0).finish()
  call(bell)
  assert.equal(state.input.keyboard.repeatEnabled, false)
  const controls = state.hooks.input.keyboard_control(state)
  assert.equal(controls.bellPercent, 70)
  assert.equal(controls.bellPitch, 500)
  assert.equal(controls.bellDuration, 50)
})

await test('XKB LatchLockState emits StateNotify group bits and preserves unrelated locks', () => {
  const state = de_state()
  const client = the_client()
  state.clients.push(client)
  const select = new Array(12).fill(0)
  select[6] = 4
  request(state, XKB.UseExtension, new Array(4).fill(0), client)
  request(state, XKB.SelectEvents, select, client)
  key(state, 66, true)
  key(state, 66, false)
  key(state, 77, true)
  key(state, 77, false)
  assert.equal(state.input.keyboard.lockedMods, 0x02 | 0x10)
  client.out.length = 0
  const body = writer({ little: true })
    .u16(3).u8(0x02).u8(0).u8(1).u8(1).u8(0).u8(0).u8(0).u8(0).i16(0).finish()
  assert.equal(request(state, XKB.LatchLockState, body, client).reply, null)
  assert.equal(state.input.keyboard.lockedMods, 0x10, 'Num Lock preserved')
  assert.equal(state.input.keyboard.lockedGroup, 1)
  assert.equal(state.input.keyboard.leds, 0x02, 'LEDs follow the lock state')
  const event = client.out.find((bytes) => bytes[1] === XKB_EVENT.StateNotify)
  assert.ok(event !== undefined, 'StateNotify emitted')
  assert.equal(event.length, 32)
  const view = view_of(event)
  assert.equal(event[13], 1, 'effective group')
  assert.equal(event[18], 1, 'locked group')
  const changed = view.getUint16(26, true)
  assert.equal((changed & 0x10) !== 0, true, 'GroupState')
  assert.equal((changed & 0x80) !== 0, true, 'GroupLock')
  assert.equal((changed & 0x08) !== 0, true, 'ModifierLock')
  assert.equal(XKB_EVENT_MASK.StateNotify, 4)
})
