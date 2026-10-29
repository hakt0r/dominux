// keymap — four-level US keymap, modifier map and structurally valid XKB GetMap.

import { test, assert } from 'test:runner'
import { reader } from '../src/protocol/reader.js'
import { XKB } from '../src/protocol/xkb.js'
import { create_state } from '../src/server/state.js'
import { make_ctx } from '../src/server/ctx.js'
import { key, keyboard_control, keyboard_state } from '../src/server/input.js'
import {
  KEYCODE_MAX, KEYCODE_MIN, KEYSYM, TABLE, evdev_to_xkeycode, keyboard_mapping,
  key_type_for, keycode_range, keysym_for, keysyms_per_keycode, modifier_map,
  symbols_for, xkb_syms, xkb_type_for, xkeycode_to_evdev,
} from '../src/server/keymap.js'
import { KEYBOARD_HANDLERS } from '../src/server/core/keyboard.js'
import { CORE } from '../src/protocol/opcodes.js'
import { extension } from '../src/ext/xkb.js'

await test('keycodes are evdev plus eight and carry four levels', () => {
  assert.deepEqual(symbols_for(38), [0x61, 0x41, 0, 0], 'keycode 38 is a/A')
  assert.deepEqual(symbols_for(10), [0x31, 0x21, 0, 0], 'keycode 10 is 1/!')
  assert.deepEqual(symbols_for(65), [0x20, 0, 0, 0], 'keycode 65 is space')
  assert.deepEqual(symbols_for(20), [0x2d, 0x5f, 0x2212, 0x2014], 'keycode 20 has AltGr levels')
  assert.deepEqual(xkb_syms(38), [0x61, 0x41], 'alphabetic keys expose two levels')
  assert.deepEqual(xkb_syms(20), [0x2d, 0x5f, 0x2212, 0x2014], 'four-level keys expose four')
})

await test('key types follow the symbol content', () => {
  assert.equal(key_type_for(38), 'ALPHABETIC')
  assert.equal(key_type_for(10), 'TWO_LEVEL')
  assert.equal(key_type_for(65), 'ONE_LEVEL')
  assert.equal(key_type_for(20), 'FOUR_LEVEL')
  assert.equal(key_type_for(79), 'TWO_LEVEL')
  assert.equal(xkb_type_for(79), 'KEYPAD')
  assert.equal(key_type_for(9), 'ONE_LEVEL')
})

await test('the modifier map binds every required modifier', () => {
  const map = modifier_map()
  assert.deepEqual([...map.shift], [50, 62])
  assert.deepEqual([...map.lock], [66])
  assert.deepEqual([...map.control], [37, 105])
  assert.deepEqual([...map.mod1], [64, 108])
  assert.deepEqual([...map.mod2], [77])
  assert.deepEqual([...map.mod3], [])
  assert.deepEqual([...map.mod4], [133, 134])
  assert.deepEqual([...map.mod5], [78])
})

await test('keyboard_mapping flattens symbols per keycode', () => {
  assert.equal(TABLE.size > 100, true, 'the table covers the keyboard')
  const flat = keyboard_mapping(38, 3, 4)
  assert.deepEqual([...flat], [0x61, 0x41, 0, 0, 0x73, 0x53, 0, 0, 0x64, 0x44, 0, 0])
  const pair = keyboard_mapping(10, 2, 2)
  assert.deepEqual([...pair], [0x31, 0x21, 0x32, 0x40])
  const range = keycode_range()
  assert.equal(range.first, 8)
  assert.equal(range.last, 255)
  assert.equal(range.count, 248)
})

const xkb_request = (minor, body, state = create_state()) => {
  const client = { id: 0, little: true, sequence: 0 }
  const req = { data: minor, seq: 1, r: reader(Uint8Array.from(body), true) }
  const ctx = make_ctx(state, client, req, { major: 128, version: [1, 0] })
  return extension.handle(ctx)
}

await test('XKB GetMap is structurally consistent', () => {
  const bytes = xkb_request(XKB.GetMap, [0, 0, 0, 0])
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

  assert.equal(bytes[0], 1, 'reply type')
  assert.equal(bytes[1], 3, 'device id')
  assert.equal(bytes.length % 4, 0, 'word aligned')
  assert.equal(view.getUint32(4, true), bytes.length / 4 - 8, 'length excludes the 32-byte header')

  assert.equal(view.getUint8(10), 8, 'min keycode')
  assert.equal(view.getUint8(11), 255, 'max keycode')
  assert.equal(view.getUint16(12, true), 0xcf, 'present components')
  assert.equal(view.getUint8(14), 0, 'first type')
  assert.equal(view.getUint8(15), 5, 'type count')
  assert.equal(view.getUint8(16), 5, 'total types')
  assert.equal(view.getUint8(17), 8, 'first key sym')
  assert.equal(view.getUint8(20), 248, 'key sym count')
  assert.equal(view.getUint8(29), 248, 'explicit count')
  assert.equal(view.getUint8(31), 37, 'first modifier key')
  assert.equal(view.getUint8(32), 11, 'modifier map count')
  assert.equal(view.getUint8(34), 64, 'first virtual mod key')
  assert.equal(view.getUint8(35), 4, 'virtual mod map count')
  assert.equal(view.getUint16(38, true), 0x07, 'virtual mods mask')

  const totalSyms = view.getUint16(18, true)
  const typeLength = 5 * 8 + (0 + 1 + 2 + 2 + 3) * 8
  const symsLength = 248 * 8 + totalSyms * 4
  const expected = 40 + typeLength + symsLength + 4 + 248 * 2 + 24 + 4 * 4
  assert.equal(bytes.length, expected, 'payload matches the declared counts')

  const firstType = 40
  assert.equal(view.getUint8(firstType), 0, 'ONE_LEVEL has no modifier mask')
  assert.equal(view.getUint8(firstType + 8), 0x01, 'TWO_LEVEL uses Shift')
  assert.equal(view.getUint8(firstType + 8 + 4), 2, 'TWO_LEVEL has two levels')
  const fourLevel = firstType + 8 + 16 + 24 + 24
  assert.equal(view.getUint8(fourLevel + 4), 4, 'FOUR_LEVEL has four levels')
  assert.equal(view.getUint8(fourLevel + 5), 3, 'FOUR_LEVEL has three map entries')
  assert.equal(KEYSYM.NoSymbol, 0)
})

await test('XKB state, controls and names replies match their structs', () => {
  const state = create_state()
  state.input.keyboard.shift = true
  state.input.keyboard.lockedMods = 0x02
  state.input.pointer.buttons = 0x03
  const state_bytes = xkb_request(XKB.GetState, [], state)
  const state_view = new DataView(state_bytes.buffer)
  assert.equal(state_bytes.length, 32)
  assert.equal(state_view.getUint8(8), 0x03, 'effective mods')
  assert.equal(state_view.getUint8(9), 0x01, 'base mods')
  assert.equal(state_view.getUint8(11), 0x02, 'locked mods')
  assert.equal(state_view.getUint16(24, true), 0x03, 'pointer buttons')

  const controls = xkb_request(XKB.GetControls, [])
  const controls_view = new DataView(controls.buffer)
  assert.equal(controls.length, 92)
  assert.equal(controls_view.getUint16(20, true), 660, 'repeat delay')
  assert.equal(controls_view.getUint16(22, true), 40, 'repeat interval')
  assert.equal(controls_view.getUint32(56, true) & 1, 1, 'repeat enabled')

  const names = xkb_request(XKB.GetNames, [0, 0, 0, 0, 0x3f, 0, 0, 0])
  const names_view = new DataView(names.buffer)
  assert.equal(names.length > 32, true)
  assert.equal(names_view.getUint32(8, true), 0x3f, 'names mask')
  assert.equal(names[32], 5, 'first counted string length')
  assert.equal(new TextDecoder().decode(names.subarray(33, 38)), 'evdev')
})

await test('GetNames publishes the rules, model, layout and variant', () => {
  const state = create_state()
  xkb_request(XKB.GetNames, [0, 0, 0, 0, 0x3f, 0, 0, 0], state)
  const root = state.resources.get(state.screen.root)
  const property = root.properties.get(state.atoms.intern('_XKB_RULES_NAMES'))
  const names = new TextDecoder().decode(property.data).split('\0')
  assert.deepEqual(names, ['evdev', 'pc105', 'us', '', ''])
})

await test('pressed keys feed keysDown and schedule repeat', () => {
  const state = create_state()
  key(state, 38, true)
  assert.equal(state.input.keysDown.has(38), true)
  assert.equal(state.input.repeatTimers.has(38), true)
  key(state, 38, false)
  assert.equal(state.input.keysDown.has(38), false)
  assert.equal(state.input.repeatTimers.has(38), false)
  key(state, 50, true)
  assert.equal(state.input.keyboard.shift, true)
  assert.equal(state.input.repeatTimers.has(50), false, 'modifiers do not repeat')
  key(state, 50, false)
  assert.equal(state.input.keyboard.shift, false)
})

await test('the table covers every X keycode with evdev helpers', () => {
  assert.equal(KEYCODE_MIN, 8)
  assert.equal(KEYCODE_MAX, 255)
  assert.equal(keysyms_per_keycode, 2)
  for (let code = KEYCODE_MIN; code <= KEYCODE_MAX; code++) {
    assert.equal(TABLE.has(code), true, `keycode ${code} present`)
    assert.equal(symbols_for(code).length, 4, `keycode ${code} holds four levels`)
  }
  assert.equal(keysym_for(38, 0), 0x61)
  assert.equal(keysym_for(38, 1), 0x41)
  assert.equal(symbols_for(107)[0], KEYSYM.Print)
  assert.equal(evdev_to_xkeycode(125), 133, 'KEY_LEFTMETA is 125 -> 133')
  assert.equal(evdev_to_xkeycode(99), 107, 'KEY_SYSRQ is 99 -> 107')
  assert.equal(xkeycode_to_evdev(133), 125)
})

await test('caps and num lock latch the modifier on press, not release', () => {
  const state = create_state()
  key(state, 66, true)
  assert.equal(state.input.keyboard.lockedMods & 0x02, 0x02, 'caps lock latched')
  key(state, 66, false)
  assert.equal(state.input.keyboard.lockedMods & 0x02, 0x02, 'release keeps the latch')
  key(state, 66, true)
  assert.equal(state.input.keyboard.lockedMods & 0x02, 0, 'second press clears it')
  key(state, 77, true)
  assert.equal(state.input.keyboard.lockedMods & 0x10, 0x10, 'num lock latched')
  const current = keyboard_state(state)
  assert.equal(current.mods, 0x10)
  assert.equal(current.baseMods, 0)
  assert.equal(current.lockedMods, 0x10)
})

const core_client = (state) => {
  const client = { id: 0, little: true, sequence: 1, out: [], closed: false }
  state.clients.push(client)
  return client
}

const core_ctx = (state, client, opcode, data, body) =>
  make_ctx(state, client, { opcode, data, seq: client.sequence, r: reader(Uint8Array.from(body), true) })

await test('ChangeKeyboardMapping replaces the range and notifies', () => {
  const state = create_state()
  const client = core_client(state)
  const body = [10, 2, 0, 0, 0x58, 0, 0, 0, 0x59, 0, 0, 0]
  KEYBOARD_HANDLERS[CORE.ChangeKeyboardMapping](core_ctx(state, client, CORE.ChangeKeyboardMapping, 1, body))
  assert.deepEqual(symbols_for(10, state.keymap), [0x58, 0x59, 0, 0], 'override is applied')
  const notify = client.out.at(-1)
  assert.equal(notify[0], 34, 'MappingNotify type')
  assert.equal(notify[1], 1, 'keyboard request')
  assert.equal(notify[4], 10, 'first keycode')
  assert.equal(notify[5], 1, 'count')

  const reply = KEYBOARD_HANDLERS[CORE.GetKeyboardMapping](core_ctx(state, client, CORE.GetKeyboardMapping, 0, [10, 1, 0, 0]))
  const view = new DataView(reply.buffer, reply.byteOffset, reply.byteLength)
  assert.equal(reply[1], 2, 'keysyms per keycode')
  assert.equal(view.getUint32(32, true), 0x58, 'base symbol')
  assert.equal(view.getUint32(36, true), 0x59, 'shift symbol')
})

await test('SetModifierMapping updates the map and notifies', () => {
  const state = create_state()
  const client = core_client(state)
  const body = [50, 66, 37, 64, 77, 0, 133, 78]
  KEYBOARD_HANDLERS[CORE.SetModifierMapping](core_ctx(state, client, CORE.SetModifierMapping, 1, body))
  assert.deepEqual([...state.modifierMap.shift], [50])
  assert.deepEqual([...state.modifierMap.lock], [66])
  assert.deepEqual([...state.modifierMap.mod3], [])
  const notify = client.out.at(-1)
  assert.equal(notify[1], 0, 'modifier request')

  const reply = KEYBOARD_HANDLERS[CORE.GetModifierMapping](core_ctx(state, client, CORE.GetModifierMapping, 0, []))
  assert.equal(reply[1], 1, 'keycodes per modifier')
  assert.deepEqual([...reply.subarray(32, 40)], body, 'modifier map round-trips')
})

await test('keyboard control stores and returns the real struct', () => {
  const state = create_state()
  const client = core_client(state)
  KEYBOARD_HANDLERS[CORE.ChangeKeyboardControl](core_ctx(state, client, CORE.ChangeKeyboardControl, 0x03, [0, 0, 0, 0, 60, 55]))
  assert.equal(keyboard_control(state).keyClickPercent, 60)
  assert.equal(keyboard_control(state).bellPercent, 55)

  const reply = KEYBOARD_HANDLERS[CORE.GetKeyboardControl](core_ctx(state, client, CORE.GetKeyboardControl, 0, []))
  const view = new DataView(reply.buffer, reply.byteOffset, reply.byteLength)
  assert.equal(reply.length, 52)
  assert.equal(reply[1], 1, 'auto-repeat enabled')
  assert.equal(view.getUint8(12), 60, 'key click percent')
  assert.equal(view.getUint8(13), 55, 'bell percent')
  assert.equal(view.getInt16(14, true), 400, 'bell pitch')
  assert.equal(view.getInt16(16, true), 100, 'bell duration')
  assert.equal(view.getUint8(20), 0xff, 'per-key auto repeat')
})

await test('XKB StateNotify uses the 32-byte layout when selected', () => {
  const state = create_state()
  const client = { id: 0, little: true, sequence: 5, out: [], closed: false }
  state.clients.push(client)
  state.byName = new Map([['XKEYBOARD', { firstEvent: 93 }]])
  const select = [0, 0, 0, 0, 0, 0, 4, 0, 0, 0, 0, 0]
  extension.handle(make_ctx(state, client, { data: XKB.SelectEvents, seq: 1, r: reader(Uint8Array.from(select), true) }, { major: 128, version: [1, 0] }))
  key(state, 50, true)
  const event = client.out.at(-1)
  assert.equal(event.length, 32, 'StateNotify is 32 bytes')
  assert.equal(event[0], 95, 'firstEvent + StateNotify')
  assert.equal(event[1], 2, 'xkbType')
  assert.equal(event[9], 0x01, 'effective mods')
  assert.equal(event[10], 0x01, 'base mods')
  const view = new DataView(event.buffer, event.byteOffset, event.byteLength)
  assert.equal(view.getUint16(26, true), 0x03, 'changed masks state and base')
  assert.equal(event[28], 50, 'keycode')
})
