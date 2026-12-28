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

export const get_map_body = (full = 0xdf, partial = 0) => {
  const w = writer({ little: true })
  w.u16(0).u16(full).u16(partial)
  for (let index = 0; index < 18; index++) w.u8(0)
  return [...w.finish()]
}

export const xkb_request = (minor, body, state = create_state()) => {
  const client = { id: 0, little: true, sequence: 0 }
  const req = { data: minor, seq: 1, r: reader(Uint8Array.from(body), true) }
  const ctx = make_ctx(state, client, req, { major: 128, version: [1, 0] })
  return extension.handle(ctx)
}

export const core_client = (state) => {
  const client = { id: 0, little: true, sequence: 1, out: [], closed: false }
  state.clients.push(client)
  return client
}

export const core_ctx = (state, client, opcode, data, body) =>
  make_ctx(state, client, { opcode, data, seq: client.sequence, r: reader(Uint8Array.from(body), true) })

export const event_client = (state, events) => {
  const client = { id: 0, little: true, sequence: 1, out: [], closed: false }
  state.clients.push(client)
  state.byName = new Map([['XKEYBOARD', { firstEvent: 93 }]])
  state.xkbSelections = new Map([[0, { events, map: 0 }]])
  return client
}

export const set_map_body = ({ present, firstKeySym = 0, syms = [], modmap = [] }) => {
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

export const set_names_body = () => {
  const w = writer({ little: true })
  w.u16(3).u16(0).u32(0x05)
  w.u8(0).u8(0).u8(0).u8(0)
  w.u32(0).u8(0).u8(0)
  w.u8(KEYCODE_MIN).u8(0).u8(0).u8(0).u16(0)
  w.u8(5).string8('pc104').align()
  w.u8(2).string8('de').align()
  return w.finish()
}
