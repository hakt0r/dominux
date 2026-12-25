// keymap — four-level US keymap, modifier map and structurally valid XKB GetMap.

import { test, assert } from 'test:runner'
import { reader } from 'rt:x11/server/protocol/reader.js'
import { XKB, XKB_EVENT, XKB_EVENT_MASK, XKB_MAP_COMPONENT } from 'rt:x11/server/protocol/xkb.js'
import { writer } from 'rt:x11/server/protocol/writer.js'
import { create_state } from '../src/server/state.js'
import { make_ctx } from 'rt:x11/server/ctx.js'
import { key, keyboard_control, keyboard_state } from '../src/server/input.js'
import {
  KEYCODE_MAX, KEYCODE_MIN, KEYSYM, TABLE, evdev_to_xkeycode, keyboard_mapping,
  key_type_for, keycode_range, keysym_for, keysyms_per_keycode, modifier_map,
  symbols_for, xkb_syms, xkb_type_for, xkeycode_to_evdev,
} from 'rt:x11/server/keymap.js'
import { KEYBOARD_HANDLERS } from 'rt:x11/server/core/keyboard.js'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { extension } from 'rt:x11/server/ext/xkb.js'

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
  assert.deepEqual([...map.mod1], [64])
  assert.deepEqual([...map.mod2], [77])
  assert.deepEqual([...map.mod3], [78])
  assert.deepEqual([...map.mod4], [133, 134])
  assert.deepEqual([...map.mod5], [108])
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

const get_map_body = (full = 0xdf, partial = 0) => {
  const w = writer({ little: true })
  w.u16(0).u16(full).u16(partial)
  for (let index = 0; index < 18; index++) w.u8(0)
  return [...w.finish()]
}

const xkb_request = (minor, body, state = create_state()) => {
  const client = { id: 0, little: true, sequence: 0 }
  const req = { data: minor, seq: 1, r: reader(Uint8Array.from(body), true) }
  const ctx = make_ctx(state, client, req, { major: 128, version: [1, 0] })
  return extension.handle(ctx)
}

await test('XKB GetMap is structurally consistent', () => {
  const bytes = xkb_request(XKB.GetMap, get_map_body())
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

  assert.equal(bytes[0], 1, 'reply type')
  assert.equal(bytes[1], 3, 'device id')
  assert.equal(bytes.length % 4, 0, 'word aligned')
  assert.equal(view.getUint32(4, true), bytes.length / 4 - 8, 'length excludes the 32-byte header')

  assert.equal(view.getUint8(10), 8, 'min keycode')
  assert.equal(view.getUint8(11), 255, 'max keycode')
  assert.equal(view.getUint16(12, true), 0xdf, 'present components')
  assert.equal(view.getUint8(14), 0, 'first type')
  assert.equal(view.getUint8(15), 5, 'type count')
  assert.equal(view.getUint8(16), 5, 'total types')
  assert.equal(view.getUint8(17), 8, 'first key sym')
  assert.equal(view.getUint8(20), 248, 'key sym count')
  assert.equal(view.getUint8(24), 248, 'action count')
  assert.equal(view.getUint8(29), 248, 'explicit range')
  assert.equal(view.getUint8(30), 0, 'sparse explicit entries are omitted')
  assert.equal(view.getUint8(31), 8, 'first modifier key')
  assert.equal(view.getUint8(32), 248, 'modifier map span')
  assert.equal(view.getUint8(33), 11, 'modifier map count')
  assert.equal(view.getUint8(34), 8, 'first virtual mod key')
  assert.equal(view.getUint8(35), 248, 'virtual mod map span')
  assert.equal(view.getUint8(36), 4, 'virtual mod map count')
  assert.equal(view.getUint16(38, true), 0x0f, 'virtual mods mask')

  const totalSyms = view.getUint16(18, true)
  const totalActs = view.getUint16(22, true)
  const typeLength = 5 * 8 + (0 + 1 + 2 + 1 + 3) * 8
  const symsLength = 248 * 8 + totalSyms * 4
  const expected = 40 + typeLength + symsLength + 248 + totalActs * 8 + 4 + 24 + 4 * 4
  assert.equal(bytes.length, expected, 'payload matches the declared counts')

  const firstType = 40
  assert.equal(view.getUint8(firstType), 0, 'ONE_LEVEL has no modifier mask')
  assert.equal(view.getUint8(firstType + 8), 0x01, 'TWO_LEVEL uses Shift')
  assert.equal(view.getUint8(firstType + 8 + 4), 2, 'TWO_LEVEL has two levels')
  assert.equal(view.getUint8(firstType + 8 + 5), 1, 'TWO_LEVEL has one map entry')
  assert.equal(view.getUint8(firstType + 16), 1, 'the TWO_LEVEL entry is active')
  assert.equal(view.getUint8(firstType + 17), 0x01, 'the TWO_LEVEL entry matches Shift')
  assert.equal(view.getUint8(firstType + 18), 1, 'the TWO_LEVEL entry targets level 1')
  assert.equal(view.getUint8(firstType + 19), 0x01, 'the TWO_LEVEL entry applies Shift')
  const fourLevel = firstType + 8 + 16 + 24 + 16
  assert.equal(view.getUint8(fourLevel + 4), 4, 'FOUR_LEVEL has four levels')
  assert.equal(view.getUint8(fourLevel + 5), 3, 'FOUR_LEVEL has three map entries')
  assert.equal(view.getUint8(fourLevel + 25), 0x81, 'the last FOUR_LEVEL entry matches Shift+Mod5')
  assert.equal(view.getUint8(fourLevel + 26), 3, 'the last FOUR_LEVEL entry targets level 3')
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
  assert.equal(controls_view.getUint8(9), 1, 'one keyboard group')
  assert.equal(controls_view.getUint16(20, true), 660, 'repeat delay')
  assert.equal(controls_view.getUint16(22, true), 40, 'repeat interval')
  assert.equal(controls_view.getUint32(56, true) & 1, 1, 'repeat enabled')

  const name_state = create_state()
  const names = xkb_request(XKB.GetNames, [0, 0, 0, 0, 0x3f, 0, 0, 0], name_state)
  const names_view = new DataView(names.buffer, names.byteOffset, names.byteLength)
  assert.equal(names.length > 32, true)
  assert.equal(names_view.getUint32(8, true), 0x3f, 'names mask follows the request')
  assert.equal(names_view.getUint32(32, true), name_state.atoms.intern('evdev'), 'keycodes name atom')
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
  assert.equal(keysyms_per_keycode, 4)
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
  const body = [10, 4, 0, 0, 0x58, 0, 0, 0, 0x59, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
  KEYBOARD_HANDLERS[CORE.ChangeKeyboardMapping](core_ctx(state, client, CORE.ChangeKeyboardMapping, 1, body))
  assert.deepEqual(symbols_for(10, state.keymap), [0x58, 0x59, 0, 0], 'override is applied')
  const notify = client.out.at(-1)
  assert.equal(notify[0], 34, 'MappingNotify type')
  assert.equal(notify[4], 1, 'keyboard request')
  assert.equal(notify[5], 10, 'first keycode')
  assert.equal(notify[6], 1, 'count')

  const reply = KEYBOARD_HANDLERS[CORE.GetKeyboardMapping](core_ctx(state, client, CORE.GetKeyboardMapping, 0, [10, 1, 0, 0]))
  const view = new DataView(reply.buffer, reply.byteOffset, reply.byteLength)
  assert.equal(reply[1], 4, 'keysyms per keycode')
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
  KEYBOARD_HANDLERS[CORE.ChangeKeyboardControl](core_ctx(state, client, CORE.ChangeKeyboardControl, 0, [3, 0, 0, 0, 60, 0, 0, 0, 55, 0, 0, 0]))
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
  assert.equal(event[0], 93, 'the XKB event base, subcode in byte 1')
  assert.equal(event[1], 2, 'xkbType')
  assert.equal(event[9], 0x01, 'effective mods')
  assert.equal(event[10], 0x01, 'base mods')
  const view = new DataView(event.buffer, event.byteOffset, event.byteLength)
  assert.equal(view.getUint16(26, true), 0x03, 'changed masks state and base')
  assert.equal(event[28], 50, 'keycode')
})

const event_client = (state, events) => {
  const client = { id: 0, little: true, sequence: 1, out: [], closed: false }
  state.clients.push(client)
  state.byName = new Map([['XKEYBOARD', { firstEvent: 93 }]])
  state.xkbSelections = new Map([[0, { events, map: 0 }]])
  return client
}

const set_map_body = ({ present, firstKeySym = 0, syms = [], modmap = [] }) => {
  const w = writer({ little: true })
  w.u16(3).u16(present).u16(0)
  w.u8(KEYCODE_MIN).u8(KEYCODE_MAX).u8(0).u8(0)
  w.u8(firstKeySym).u8(syms.length).u16(syms.reduce((total, entry) => total + entry.values.length, 0))
  w.u8(0).u8(0).u16(0)
  w.u8(0).u8(0).u8(0).u8(0)
  w.u8(0).u8(0).u8(KEYCODE_MIN).u8(modmap.length)
  w.u8(0).u8(0).u8(0).u8(0)
  w.u16(0)
  for (const entry of syms) {
    w.u8(0).u8(0).u8(0).u8(0).u8(0).u8(entry.values.length).u16(entry.values.length)
    for (const value of entry.values) w.u32(value)
  }
  for (const [keycode, mods] of modmap) w.u8(keycode).u8(mods)
  return w.finish()
}

const set_names_body = () => {
  const w = writer({ little: true })
  w.u16(3).u16(0).u32(0x05)
  w.u8(0).u8(0).u8(0).u8(0)
  w.u32(0).u8(0).u8(0)
  w.u8(KEYCODE_MIN).u8(0).u8(0).u8(0).u16(0)
  w.u8(5).string8('pc104').align()
  w.u8(2).string8('de').align()
  return w.finish()
}

await test('XKB SetMap applies keysyms and the modifier map', () => {
  const state = create_state()
  const client = event_client(state, XKB_EVENT_MASK.MapNotify)
  const body = set_map_body({
    present: XKB_MAP_COMPONENT.KeySyms | XKB_MAP_COMPONENT.ModifierMap,
    firstKeySym: 10,
    syms: [{ values: [0x58, 0x59] }],
    modmap: [[10, 0x01]],
  })
  assert.equal(xkb_request(XKB.SetMap, body, state), null)
  assert.deepEqual(symbols_for(10, state.keymap), [0x58, 0x59, 0, 0], 'uploaded syms override the base')
  assert.deepEqual([...state.modifierMap.shift], [10, 50, 62], 'modifier map gains the uploaded key')
  const event = client.out.at(-1)
  assert.equal(event.length, 32)
  assert.equal(event[0], 93, 'the XKB event base, subcode in byte 1')
  assert.equal(event[1], XKB_EVENT.MapNotify)
})

await test('XKB indicator and compat mutators answer without protocol errors', () => {
  const state = create_state()
  const indicator = xkb_request(XKB.GetIndicatorMap, new Array(8).fill(0), state)
  const indicator_view = new DataView(indicator.buffer, indicator.byteOffset, indicator.byteLength)
  assert.equal(indicator.length, 32)
  assert.equal(indicator[1], 3, 'device id')
  assert.equal(indicator_view.getUint32(8, true), 0, 'no indicator maps')
  const maps = new Array(12).fill(0)
  assert.equal(xkb_request(XKB.SetIndicatorMap, [0, 0, 0, 0, 1, 0, 0, 0, ...maps], state), null)
  assert.equal(state.xkbIndicators.which, 1)
  assert.equal(state.xkbIndicators.maps.length, 1)

  const compat = xkb_request(XKB.GetCompatMap, new Array(12).fill(0), state)
  const compat_view = new DataView(compat.buffer, compat.byteOffset, compat.byteLength)
  assert.equal(compat_view.getUint8(8), 0x0f, 'compat group mask')
  const compatCount = compat_view.getUint16(12, true)
  assert.equal(compatCount > 4, true, 'standard sym interpretations are present')
  assert.equal(compat_view.getUint16(14, true), compatCount, 'total sym interpretation count')
  assert.equal(compat.length, 32 + 16 + compatCount * 16)
  const set = [0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0]
  assert.equal(xkb_request(XKB.SetCompatMap, set, state), null)
  assert.equal(state.xkbCompat.recomputeActions, 1)
  assert.equal(state.keymap, undefined, 'compat upload does not touch the keymap')
})

await test('XKB SetNames stores component names and notifies', () => {
  const state = create_state()
  const client = event_client(state, XKB_EVENT_MASK.NewKeyboardNotify)
  assert.equal(xkb_request(XKB.SetNames, set_names_body(), state), null)
  assert.equal(state.xkbNames.keycodes, 'pc104')
  assert.equal(state.xkbNames.symbols, 'de')
  assert.equal(state.xkbNames.types, 'complete')
  const event = client.out.at(-1)
  assert.equal(event.length, 32)
  assert.equal(event[0], 93, 'the XKB event base, subcode in byte 1')
  assert.equal(event[1], XKB_EVENT.NewKeyboardNotify)
  const view = new DataView(event.buffer, event.byteOffset, event.byteLength)
  assert.equal(view.getUint16(16, true), 0x03, 'keycodes and geometry changed')
  const names = xkb_request(XKB.GetNames, [0, 0, 0, 0, 0x3f, 0, 0, 0], state)
  const names_view = new DataView(names.buffer, names.byteOffset, names.byteLength)
  assert.equal(names_view.getUint32(32, true), state.atoms.intern('pc104'), 'GetNames returns the upload')
})

await test('XKB geometry and GetKbdByName answer honestly', () => {
  const state = create_state()
  const geometry = xkb_request(XKB.GetGeometry, [0, 0, 0, 0, 0x2a, 0, 0, 0], state)
  const geometry_view = new DataView(geometry.buffer, geometry.byteOffset, geometry.byteLength)
  assert.equal(geometry.length, 32)
  assert.equal(geometry_view.getUint32(8, true), 0x2a, 'requested name echoed')
  assert.equal(geometry[12], 0, 'found is false')
  assert.equal(xkb_request(XKB.SetGeometry, new Array(24).fill(0), state), null)
  assert.equal(state.xkbGeometry.name, 0)

  const kbd = xkb_request(XKB.GetKbdByName, new Array(8).fill(0), state)
  const kbd_view = new DataView(kbd.buffer, kbd.byteOffset, kbd.byteLength)
  assert.equal(kbd.length, 32)
  assert.equal(kbd_view.getUint16(12, true), 0, 'found is zero')
  assert.equal(kbd_view.getUint16(14, true), 0, 'reported is zero')
})

await test('XKB SetDeviceInfo and SetDebuggingFlags update state', () => {
  const state = create_state()
  assert.equal(xkb_request(XKB.SetDeviceInfo, [3, 0, 0, 0, 0, 0, 0, 0], state), null)
  assert.equal(state.xkbDeviceInfo.device, 3)

  const flags = [0, 0, 0, 0, 0xff, 0xff, 0xff, 0xff, 5, 0, 0, 0, 0xff, 0xff, 0xff, 0xff, 6, 0, 0, 0]
  const reply = xkb_request(XKB.SetDebuggingFlags, flags, state)
  const view = new DataView(reply.buffer, reply.byteOffset, reply.byteLength)
  assert.equal(reply.length, 32)
  assert.equal(view.getUint32(4, true), 0, 'length excludes the header')
  assert.equal(view.getUint32(8, true), 5, 'current flags echoed')
  assert.equal(view.getUint32(12, true), 6, 'current ctrls echoed')
  assert.equal(view.getUint32(16, true), 5, 'supported flags echoed')
  assert.equal(state.xkbDebug.flags, 5)
})

