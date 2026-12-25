import { test, assert } from 'test:runner'
import { reader } from 'rt:x11/server/protocol/reader.js'
import { writer } from 'rt:x11/server/protocol/writer.js'
import { make_ctx } from 'rt:x11/server/ctx.js'
import { XKB, XKB_EVENT, XKB_EVENT_MASK, XKB_MAP_COMPONENT } from 'rt:x11/server/protocol/xkb.js'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { KEYSYM } from 'rt:x11/server/keymap.js'
import { KEYBOARD_HANDLERS } from 'rt:x11/server/core/keyboard.js'
import { create_state } from '../src/server/state.js'
import { key } from '../src/server/input.js'
import { extension } from 'rt:x11/server/ext/xkb.js'
import { de_model } from './fixtures/xkb-de.js'

const the_client = (id = 0) => ({ id, little: true, sequence: 1, out: [], closed: false })

const request = (state, minor, body, client = the_client()) => {
  const ctx = make_ctx(state, client, { data: minor, seq: 1, r: reader(Uint8Array.from(body), true) }, { major: 128, version: [1, 0] })
  return { reply: extension.handle(ctx), client }
}

const view_of = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const get_map_body = (full = 0xdf, partial = 0) => {
  const w = writer({ little: true })
  w.u16(0).u16(full).u16(partial)
  for (let index = 0; index < 18; index++) w.u8(0)
  return [...w.finish()]
}

const de_state = () => {
  const state = create_state()
  state.keymapModel = de_model()
  state.byName = new Map([['XKEYBOARD', { firstEvent: 93 }]])
  return state
}

const parse_types = (bytes, view) => {
  const types = []
  let offset = 40
  const count = bytes[15]
  for (let index = 0; index < count; index++) {
    const mask = bytes[offset]
    const realMods = bytes[offset + 1]
    const vmods = view.getUint16(offset + 2, true)
    const levels = bytes[offset + 4]
    const entries = bytes[offset + 5]
    const preserve = bytes[offset + 6]
    offset += 8
    const map = []
    for (let entry = 0; entry < entries; entry++) {
      map.push({
        active: bytes[offset], mask: bytes[offset + 1], level: bytes[offset + 2],
        realMods: bytes[offset + 3], vmods: view.getUint16(offset + 4, true),
      })
      offset += 8
    }
    const preserveEntries = []
    if (preserve === 1) {
      for (let entry = 0; entry < entries; entry++) {
        preserveEntries.push({ mask: bytes[offset], realMods: bytes[offset + 1], vmods: view.getUint16(offset + 2, true) })
        offset += 4
      }
    }
    types.push({ mask, realMods, vmods, levels, entries: map, preserve: preserveEntries })
  }
  return { types, offset }
}

const parse_get_map = (bytes) => {
  const view = view_of(bytes)
  const nTypes = bytes[15]
  const nKeySyms = bytes[20]
  const firstKeySym = bytes[17]
  const totalSyms = view.getUint16(18, true)
  const nKeyActs = bytes[24]
  const totalActs = view.getUint16(22, true)
  const firstKeyAct = bytes[21]
  const type_parse = parse_types(bytes, view)
  const types = type_parse.types
  let offset = type_parse.offset
  const keys = new Map()
  for (let index = 0; index < nKeySyms; index++) {
    const code = firstKeySym + index
    const kt = [bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]]
    const groupInfo = bytes[offset + 4]
    const width = bytes[offset + 5]
    const nSyms = view.getUint16(offset + 6, true)
    offset += 8
    const syms = []
    for (let sym = 0; sym < nSyms; sym++) {
      syms.push(view.getUint32(offset, true))
      offset += 4
    }
    keys.set(code, { kt, groupInfo, width, nSyms, syms })
  }
  const counts = []
  for (let index = 0; index < nKeyActs; index++) counts.push(bytes[offset + index])
  offset += nKeyActs
  offset += (4 - (offset & 3)) & 3
  const actions = new Map()
  for (let index = 0; index < nKeyActs; index++) {
    const count = counts[index]
    if (count === 0) continue
    const list = []
    for (let action = 0; action < count; action++) list.push(Uint8Array.from(bytes.subarray(offset, offset + 8)))
    offset += count * 8
    actions.set(firstKeyAct + index, list)
  }
  return { nTypes, types, totalSyms, totalActs, keys, actions, offset }
}

await test('XKB GetMap emits multi-group syms, types and modifier actions', () => {
  const state = de_state()
  const model = state.keymapModel
  const { reply } = request(state, XKB.GetMap, get_map_body())
  const view = view_of(reply)
  assert.equal(reply[0], 1, 'reply type')
  assert.equal(reply[1], 3, 'device id')
  assert.equal(view.getUint16(12, true), 0xdf, 'present components')
  assert.equal(view.getUint8(10), 8, 'min keycode')
  assert.equal(view.getUint8(11), 255, 'max keycode')
  assert.equal(view.getUint8(15), model.types.length, 'type count')
  assert.equal(view.getUint8(20), 248, 'key sym range')
  assert.equal(view.getUint8(24), 248, 'action range')
  assert.equal(view.getUint8(30), 0, 'no explicit overrides')
  assert.equal(view.getUint16(38, true), 0x0f, 'virtual mods mask')
  const parsed = parse_get_map(reply)
  const expectedSyms = [...model.keys.values()].reduce((sum, key) => sum + key.width * key.groupCount, 0)
  assert.equal(parsed.totalSyms, expectedSyms, 'grouped syms are counted')
  assert.equal(parsed.keys.get(47).groupInfo & 0x0f, 2, 'key 47 has two groups')
  assert.equal(parsed.keys.get(47).width, 4, 'width is four levels')
  assert.equal(parsed.keys.get(47).nSyms, 8, 'two groups times four levels')
  assert.deepEqual(parsed.keys.get(47).syms, [
    0xf6, 0xd6, 0xfe57, 0xfe58,
    0x3b, 0x3a, 0, 0,
  ])
  assert.equal(parsed.keys.get(108).syms[0], KEYSYM.ISO_Level3_Shift)
  assert.equal(parsed.keys.get(108).groupInfo, 1)
  const fourType = parsed.types[parsed.keys.get(47).kt[0]]
  assert.equal(fourType.levels, 4)
  assert.deepEqual(fourType.entries.find((entry) => entry.mask === 0x81), {
    active: 1, mask: 0x81, level: 3, realMods: 0x81, vmods: 0,
  })
  assert.equal(parsed.actions.get(108)[0][0], 1, 'AltGr is a SetMods action')
  assert.equal(parsed.actions.get(108)[0][3], 0x80, 'AltGr sets Mod5')
  assert.equal(parsed.actions.get(66)[0][0], 3, 'Caps Lock is LockMods')
  assert.equal(parsed.actions.get(109)[0][0], 6, 'group key is LockGroup')
  assert.equal(parsed.actions.get(109)[0][2], 1, 'group key moves forward')
  assert.equal(parsed.offset < reply.length, true, 'payload has modmap and vmodmap after actions')
})

await test('XKB GetMap emits only the components selected by the full mask', () => {
  const state = de_state()
  const requested = XKB_MAP_COMPONENT.KeyTypes | XKB_MAP_COMPONENT.KeySyms
  const { reply } = request(state, XKB.GetMap, get_map_body(requested))
  const view = view_of(reply)
  assert.equal(view.getUint16(12, true), requested, 'present matches the requested components')
  assert.equal(view.getUint8(15), state.keymapModel.types.length, 'types present')
  assert.equal(view.getUint8(20), 248, 'key sym range present')
  assert.equal(view.getUint8(21), 0, 'no key actions')
  assert.equal(view.getUint8(24), 0, 'no action counts')
  assert.equal(view.getUint8(32), 0, 'no modifier map')
  assert.equal(view.getUint8(35), 0, 'no virtual mod map')
  const parsed = parse_get_map(reply)
  assert.equal(parsed.offset, reply.length, 'payload ends after the requested sections')
  assert.deepEqual(parsed.keys.get(47).syms, [0xf6, 0xd6, 0xfe57, 0xfe58, 0x3b, 0x3a, 0, 0])
})

await test('XKB GetMap honors a partial key syms range', () => {
  const state = de_state()
  const w = writer({ little: true })
  w.u16(0).u16(0).u16(XKB_MAP_COMPONENT.KeySyms)
  w.u8(0).u8(0).u8(47).u8(1).u8(0).u8(0).u8(0).u8(0)
  w.u16(0)
  w.u8(0).u8(0).u8(0).u8(0).u8(0).u8(0)
  w.u16(0)
  const { reply } = request(state, XKB.GetMap, [...w.finish()])
  const view = view_of(reply)
  assert.equal(view.getUint16(12, true), XKB_MAP_COMPONENT.KeySyms, 'present partial key syms only')
  assert.equal(view.getUint8(17), 47, 'first key sym')
  assert.equal(view.getUint8(20), 1, 'one keycode entry')
  assert.equal(view.getUint16(18, true), 8, 'two groups of four levels')
  const parsed = parse_get_map(reply)
  assert.equal(parsed.keys.size, 1, 'only the requested keycode')
  assert.deepEqual(parsed.keys.get(47).syms, [0xf6, 0xd6, 0xfe57, 0xfe58, 0x3b, 0x3a, 0, 0])
  assert.equal(parsed.offset, reply.length, 'payload ends after the key entry')
})

await test('XKB GetCompatMap publishes real modifier and group interpretations', () => {
  const state = de_state()
  const body = writer({ little: true }).u16(3).u8(0).u8(1).u16(0).u16(0).finish()
  const { reply } = request(state, XKB.GetCompatMap, body)
  const view = view_of(reply)
  assert.equal(reply[0], 1)
  assert.equal(view.getUint8(8), 0x0f, 'all group compat masks')
  assert.equal(view.getUint16(10, true), 0, 'first SI')
  const count = view.getUint16(12, true)
  assert.equal(view.getUint16(14, true), count, 'total SI')
  assert.equal(reply.length, 32 + 16 + count * 16)
  const entries = []
  for (let index = 0; index < count; index++) {
    const at = 48 + index * 16
    entries.push({
      sym: view.getUint32(at, true), mods: reply[at + 4], match: reply[at + 5],
      virtualMod: reply[at + 6], flags: reply[at + 7], action: reply.subarray(at + 8, at + 16),
    })
  }
  const altgr = entries.find((entry) => entry.sym === KEYSYM.ISO_Level3_Shift)
  assert.equal(altgr.action[0], 1, 'SetMods')
  assert.equal(altgr.action[3], 0x80, 'Mod5')
  const next = entries.find((entry) => entry.sym === KEYSYM.ISO_Next_Group)
  assert.equal(next.action[0], 6, 'LockGroup')
  assert.equal(next.action[2], 1, '+1 group')
  const scroll = entries.find((entry) => entry.sym === KEYSYM.Scroll_Lock)
  assert.equal(scroll.action[0], 3, 'LockMods')
  assert.equal(scroll.action[3], 0x20, 'Mod3')
})

await test('XKB SetCompatMap parses syminterps and truncates the map', () => {
  const state = de_state()
  const w = writer({ little: true })
  w.u16(3).u8(0).u8(1).u8(1).u8(0).u16(0).u16(1).u16(0)
  w.u32(0x61).u8(0xff).u8(1).u8(0xff).u8(0).bytes(Uint8Array.of(1, 1, 1, 1, 0, 0, 0, 0))
  const { reply } = request(state, XKB.SetCompatMap, w.finish())
  assert.equal(reply, null)
  assert.equal(state.xkbCompat.truncateSI, 1)
  const body = writer({ little: true }).u16(3).u8(0).u8(1).u16(0).u16(0).finish()
  const got = request(state, XKB.GetCompatMap, body).reply
  const view = view_of(got)
  assert.equal(view.getUint16(12, true), 1, 'one stored interpretation')
  assert.equal(got.length, 32 + 16 + 16)
  assert.equal(view.getUint32(48, true), 0x61)
})

await test('XKB SetMap parses multi-group keysyms and modifier maps', () => {
  const state = de_state()
  const model = state.keymapModel
  const existing = model.keys.get(47)
  const w = writer({ little: true })
  const present = XKB_MAP_COMPONENT.KeySyms | XKB_MAP_COMPONENT.ModifierMap
  w.u16(3).u16(present).u16(0)
  w.u8(8).u8(255).u8(0).u8(0)
  w.u8(47).u8(1).u16(8)
  w.u8(0).u8(0).u16(0)
  w.u8(0).u8(0).u8(0).u8(0)
  w.u8(0).u8(0).u8(10).u8(1)
  w.u8(0).u8(0).u8(0).u8(0)
  w.u16(0)
  w.u8(existing.kt[0]).u8(existing.kt[1]).u8(0).u8(0)
  w.u8(2).u8(4).u16(8)
  for (const sym of [0xf6, 0xd6, 0xfe57, 0xfe58, 0x3b, 0x3a, 0, 0]) w.u32(sym)
  w.u8(10).u8(0x01)
  const { reply } = request(state, XKB.SetMap, w.finish())
  assert.equal(reply, null)
  const key47 = model.keys.get(47)
  assert.equal(key47.groupCount, 2)
  assert.equal(key47.width, 4)
  assert.deepEqual(key47.groups, [[0xf6, 0xd6, 0xfe57, 0xfe58], [0x3b, 0x3a, 0, 0]])
  assert.deepEqual(state.keymap.get(47), [0xf6, 0xd6, 0xfe57, 0xfe58])
  assert.equal(model.modmap.shift.includes(10), true)
  assert.equal(state.modifierMap.shift.includes(10), true)
  const map = request(state, XKB.GetMap, get_map_body()).reply
  const parsed = parse_get_map(map)
  assert.equal(parsed.keys.get(47).groupInfo & 0x0f, 2)
  assert.deepEqual(parsed.keys.get(47).syms, [0xf6, 0xd6, 0xfe57, 0xfe58, 0x3b, 0x3a, 0, 0])
})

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
    opcode: CORE.GetKeyboardMapping, data: 0, seq: 1, r: reader(Uint8Array.from([47, 1, 0, 0]), true),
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
  const call = (body) => KEYBOARD_HANDLERS[CORE.ChangeKeyboardControl](make_ctx(state, client, {
    opcode: CORE.ChangeKeyboardControl, data: 0, seq: 1, r: reader(body, true),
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
