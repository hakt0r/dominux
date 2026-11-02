// keymap — turn the server's own key table into an XKB v1 keymap string for
// wl_keyboard.keymap. Keysyms stay numeric so the text needs no name table.

import {
  KEY_TYPES, KEY_TYPE_INDEX, MODIFIER_NAMES, key_name, keycode_range, modifier_map,
  symbols_for, xkb_type_for,
} from 'rt:x11/server/keymap.js'

const MODIFIER_NAMES_XKB = Object.freeze({
  shift: 'Shift', lock: 'Lock', control: 'Control',
  mod1: 'Mod1', mod2: 'Mod2', mod3: 'Mod3', mod4: 'Mod4', mod5: 'Mod5',
})

const TYPES = Object.freeze([
  'type "ONE_LEVEL" { modifiers = none; map[none] = Level1; };',
  'type "TWO_LEVEL" { modifiers = Shift; map[Shift] = Level2; map[none] = Level1; };',
  'type "ALPHABETIC" { modifiers = Shift+Lock; map[Shift] = Level2; map[Lock] = Level2; map[none] = Level1; };',
  'type "KEYPAD" { modifiers = Shift+Mod2; map[Shift] = Level2; map[Mod2] = Level2; map[none] = Level1; };',
  'type "FOUR_LEVEL" { modifiers = Shift+Mod5; map[Shift] = Level2; map[Mod5] = Level3; map[Shift+Mod5] = Level4; map[none] = Level1; };',
])

const INTERPRETATIONS = Object.freeze([
  'interpret Shift_L+AnyOfOrNone(all) { action = SetMods(modifiers=Shift); };',
  'interpret Shift_R+AnyOfOrNone(all) { action = SetMods(modifiers=Shift); };',
  'interpret Control_L+AnyOfOrNone(all) { action = SetMods(modifiers=Control); };',
  'interpret Control_R+AnyOfOrNone(all) { action = SetMods(modifiers=Control); };',
  'interpret Alt_L+AnyOfOrNone(all) { action = SetMods(modifiers=Mod1); };',
  'interpret Alt_R+AnyOfOrNone(all) { action = SetMods(modifiers=Mod1); };',
  'interpret Super_L+AnyOfOrNone(all) { action = SetMods(modifiers=Mod4); };',
  'interpret Super_R+AnyOfOrNone(all) { action = SetMods(modifiers=Mod4); };',
  'interpret Caps_Lock+AnyOfOrNone(all) { action = LockMods(modifiers=Lock); };',
  'interpret Num_Lock+AnyOfOrNone(all) { action = LockMods(modifiers=Mod2); };',
  'interpret Scroll_Lock+AnyOfOrNone(all) { action = LockMods(modifiers=Mod5); };',
])

const symbol_text = (value) => `0x${(value >>> 0).toString(16)}`

const keycode_lines = (first, last) => {
  const lines = [`  minimum = ${first};`, `  maximum = ${last};`]
  for (let code = first; code <= last; code++) lines.push(`  <${key_name(code)}> = ${code};`)
  return lines
}

const symbol_lines = (first, last, state) => {
  const lines = []
  for (let code = first; code <= last; code++) {
    const type = xkb_type_for(code, state.keymap)
    const levels = KEY_TYPES[KEY_TYPE_INDEX[type]].levels
    const values = symbols_for(code, state.keymap).slice(0, levels)
    lines.push(`  key <${key_name(code)}> { type[Group1] = "${type}", [ ${values.map(symbol_text).join(', ')} ] };`)
  }
  return lines
}

const modifier_lines = (state) => {
  const map = modifier_map(state.modifierMap)
  return MODIFIER_NAMES
    .map((name) => [MODIFIER_NAMES_XKB[name], Array.from(map[name])])
    .filter(([, codes]) => codes.length > 0)
    .map(([name, codes]) => `  modifier_map ${name} { ${codes.map((code) => `<${key_name(code)}>`).join(', ')} };`)
}

export const build_keymap = (state = {}) => {
  const { first, last } = keycode_range()
  const lines = [
    'xkb_keymap {',
    'xkb_keycodes "dominux" {',
    ...keycode_lines(first, last),
    '};',
    'xkb_types "dominux" {',
    ...TYPES,
    '};',
    'xkb_compatibility "dominux" {',
    ...INTERPRETATIONS,
    '};',
    'xkb_symbols "dominux" {',
    ...symbol_lines(first, last, state),
    ...modifier_lines(state),
    '};',
    '};',
    '',
  ]
  return lines.join('\n')
}
