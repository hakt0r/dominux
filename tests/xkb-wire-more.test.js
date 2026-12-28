import { assert, test } from 'test:runner'
import { writer } from 'rt:x11/server/protocol/writer.js'
import { XKB, XKB_MAP_COMPONENT } from 'rt:x11/server/protocol/xkb.js'
import { KEYSYM } from 'rt:x11/server/keymap.js'
import { key } from '../src/server/input.js'
import { de_state, get_map_body, parse_get_map, request, view_of } from './xkb-wire-more-helpers.js'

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
    0xf6,
    0xd6,
    0xfe57,
    0xfe58,
    0x3b,
    0x3a,
    0,
    0,
  ])
  assert.equal(parsed.keys.get(108).syms[0], KEYSYM.ISO_Level3_Shift)
  assert.equal(parsed.keys.get(108).groupInfo, 1)
  const fourType = parsed.types[parsed.keys.get(47).kt[0]]
  assert.equal(fourType.levels, 4)
  assert.deepEqual(fourType.entries.find((entry) => entry.mask === 0x81), {
    active: 1,
    mask: 0x81,
    level: 3,
    realMods: 0x81,
    vmods: 0,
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
      sym: view.getUint32(at, true),
      mods: reply[at + 4],
      match: reply[at + 5],
      virtualMod: reply[at + 6],
      flags: reply[at + 7],
      action: reply.subarray(at + 8, at + 16),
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
