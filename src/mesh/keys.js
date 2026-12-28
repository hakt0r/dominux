// keys — keysym/keycode mapping and X modifier translation through the core
// GetKeyboardMapping reply.

import { get_keyboard_mapping, u32_at } from 'rt:x11/wire.js'

export const MODIFIER_MASK = Object.freeze({
  SHIFT: 1 << 0,
  LOCK: 1 << 1,
  CONTROL: 1 << 2,
  MOD1: 1 << 3,
  MOD2: 1 << 4,
  MOD3: 1 << 5,
  MOD4: 1 << 6,
  MOD5: 1 << 7,
  BUTTON1: 1 << 8,
  BUTTON2: 1 << 9,
  BUTTON3: 1 << 10,
  BUTTON4: 1 << 11,
  BUTTON5: 1 << 12,
})

const HEADER_BYTES = 32
const DEFAULT_FIRST = 8
const DEFAULT_COUNT = 248
const the_error = (error) => error

export const keymap_from_reply = (reply, first = DEFAULT_FIRST) => {
  const per = reply[1]
  const rows = new Map()
  if (!(per > 0)) return { per, first, rows }
  const total = Math.floor((reply.length - HEADER_BYTES) / 4)
  const count = Math.floor(total / per)
  for (let index = 0; index < count; index++) {
    const keycode = first + index
    const keysyms = []
    for (let level = 0; level < per; level++) {
      keysyms.push(u32_at(reply, HEADER_BYTES + (index * per + level) * 4))
    }
    rows.set(keycode, keysyms)
  }
  return { per, first, rows }
}

export const load_keymap = async (connection, { first = DEFAULT_FIRST, count = DEFAULT_COUNT } = {}) => {
  if (connection === null || connection === undefined || typeof connection.roundtrip !== 'function') {
    return new Error('mesh keys: an X connection with roundtrip() is required')
  }
  const reply = await Promise.resolve()
    .then(() => connection.roundtrip(get_keyboard_mapping(first, count)))
    .catch(the_error)
  if (reply instanceof Error) return reply
  if (!(reply instanceof Uint8Array) || reply[0] !== 1) return new Error('GetKeyboardMapping did not return a reply')
  return keymap_from_reply(reply, first)
}

export const empty_keymap = (first = DEFAULT_FIRST) => ({ per: 0, first, rows: new Map() })

export const keysyms_for_keycode = (keymap, keycode) => keymap?.rows?.get(keycode) ?? []

export const keysym_for_keycode = (keymap, keycode, modifiers = 0) => {
  const row = keysyms_for_keycode(keymap, keycode)
  if (row.length === 0) return 0
  const shifted = (modifiers & MODIFIER_MASK.SHIFT) !== 0
  const preferred = shifted && row.length > 1 ? 1 : 0
  if (row[preferred] !== undefined && row[preferred] !== 0) return row[preferred]
  for (const keysym of row) if (keysym !== 0) return keysym
  return 0
}

export const keycode_for_keysym = (keymap, keysym, modifiers = 0) => {
  if (!Number.isInteger(keysym) || keysym <= 0 || keymap === undefined || keymap === null) return null
  const preferred = (modifiers & MODIFIER_MASK.SHIFT) !== 0 ? 1 : 0
  let fallback = null
  for (const [keycode, row] of keymap.rows ?? []) {
    if (row[preferred] === keysym) return keycode
    for (const value of row) {
      if (value === keysym && fallback === null) fallback = keycode
    }
  }
  return fallback
}

export const update_keymap = (keymap, reply, first = keymap?.first ?? DEFAULT_FIRST) =>
  keymap_from_reply(reply, first)
