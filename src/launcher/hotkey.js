import { concat, request, u16, u32, u8 } from 'rt:x11/wire.js'
export const MOD4_MASK = 1 << 6
export const LOCK_MASK = 1 << 1
export const NUM_LOCK_MASK = 1 << 4
export const D_KEYSYMS = Object.freeze([0x64, 0x44])
const GRAB_KEY = 33, UNGRAB_KEY = 34, GRAB_MODE_ASYNC = 1
const EXTRA_MODIFIERS = Object.freeze([0, LOCK_MASK, NUM_LOCK_MASK, LOCK_MASK | NUM_LOCK_MASK])
const PAD3 = new Uint8Array(3), PAD2 = new Uint8Array(2)
export const modifier_combinations = (base = MOD4_MASK) => EXTRA_MODIFIERS.map((extra) => base | extra)
export const is_toggle_key = (keyval, state = 0) =>
  (Number(state) & MOD4_MASK) !== 0 && D_KEYSYMS.includes(Number(keyval))
export const keycodes_for = (mapping, keysyms = D_KEYSYMS) => {
  const { first = 8, per = 0, keysyms: table = [] } = mapping ?? {}
  if (!(per > 0)) return []
  const wanted = new Set(keysyms), columns = Math.min(per, 2), count = Math.floor(table.length / per), found = []
  for (let index = 0; index < count; index += 1) {
    for (let column = 0; column < columns; column += 1) {
      if (!wanted.has(table[index * per + column])) continue
      found.push(first + index)
      break
    }
  }
  return found
}
export const grab_key = ({ window, keycode, modifiers = MOD4_MASK, owner_events = false }) =>
  request(
    GRAB_KEY,
    owner_events ? 1 : 0,
    concat([u32(window), u16(modifiers), u8(keycode), u8(GRAB_MODE_ASYNC), u8(GRAB_MODE_ASYNC), PAD3]),
  )
export const ungrab_key = ({ window, keycode, modifiers = MOD4_MASK }) =>
  request(UNGRAB_KEY, keycode & 0xff, concat([u32(window), u16(modifiers), PAD2]))
export const hotkey_requests = (mapping, window, build = grab_key) => {
  const keycodes = keycodes_for(mapping), modifiers = modifier_combinations()
  const packets = keycodes.flatMap((keycode) => modifiers.map((mask) => build({ window, keycode, modifiers: mask })))
  return { keycodes, modifiers, packets }
}
