import { assert, test } from 'test:runner'
import { reader } from 'rt:x11/server/protocol/reader.js'
import { XKB, XKB_EVENT, XKB_EVENT_MASK, XKB_MAP_COMPONENT } from 'rt:x11/server/protocol/xkb.js'
import { writer } from 'rt:x11/server/protocol/writer.js'
import { create_state } from '../src/server/state.js'
import { make_ctx } from 'rt:x11/server/ctx.js'
import { key, keyboard_control, keyboard_state } from '../src/server/input.js'
import {
  evdev_to_xkeycode,
  key_type_for,
  keyboard_mapping,
  KEYCODE_MAX,
  KEYCODE_MIN,
  keycode_range,
  KEYSYM,
  keysym_for,
  keysyms_per_keycode,
  modifier_map,
  symbols_for,
  TABLE,
  xkb_syms,
  xkb_type_for,
  xkeycode_to_evdev,
} from 'rt:x11/server/keymap.js'
import { KEYBOARD_HANDLERS } from 'rt:x11/server/core/keyboard.js'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { extension } from 'rt:x11/server/ext/xkb.js'
import {
  core_client,
  core_ctx,
  event_client,
  get_map_body,
  set_map_body,
  set_names_body,
  xkb_request,
} from './keymap-helpers.js'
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

  const reply = KEYBOARD_HANDLERS[CORE.GetKeyboardMapping](
    core_ctx(state, client, CORE.GetKeyboardMapping, 0, [10, 1, 0, 0]),
  )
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
  KEYBOARD_HANDLERS[CORE.ChangeKeyboardControl](
    core_ctx(state, client, CORE.ChangeKeyboardControl, 0, [3, 0, 0, 0, 60, 0, 0, 0, 55, 0, 0, 0]),
  )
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
  extension.handle(
    make_ctx(state, client, { data: XKB.SelectEvents, seq: 1, r: reader(Uint8Array.from(select), true) }, {
      major: 128,
      version: [1, 0],
    }),
  )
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
