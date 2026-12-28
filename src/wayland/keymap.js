import { KEYCODE_MAX, KEYCODE_MIN, key_name } from 'rt:x11/server/keymap.js'
import { builtin_model } from 'rt:x11/server/ext/xkb-model.js'

const MOD_NAMES = Object.freeze(['Shift', 'Lock', 'Control', 'Mod1', 'Mod2', 'Mod3', 'Mod4', 'Mod5'])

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
  'interpret Scroll_Lock+AnyOfOrNone(all) { action = LockMods(modifiers=Mod3); };',
  'interpret ISO_Level3_Shift+AnyOfOrNone(all) { action = SetMods(modifiers=Mod5); };',
  'interpret ISO_Level3_Lock+AnyOfOrNone(all) { action = LockMods(modifiers=Mod5); };',
  'interpret ISO_Next_Group+AnyOfOrNone(all) { action = LockGroup(group=+1); };',
  'interpret ISO_Prev_Group+AnyOfOrNone(all) { action = LockGroup(group=-1); };',
  'interpret Mode_switch+AnyOfOrNone(all) { action = SetGroup(group=+1); };',
])

const MODIFIER_NAMES_XKB = Object.freeze({
  shift: 'Shift', lock: 'Lock', control: 'Control',
  mod1: 'Mod1', mod2: 'Mod2', mod3: 'Mod3', mod4: 'Mod4', mod5: 'Mod5',
})

const symbol_text = (value) => `0x${(value >>> 0).toString(16)}`
const model_of = (state) => state.xkb?.model ?? state.keymapModel ?? builtin_model()

export const repeat_info_of = (keyboard = {}) => {
  const delay = Math.max(0, Math.round(Number(keyboard.repeatDelay ?? 0) || 0))
  const interval = Math.max(0, Number(keyboard.repeatInterval ?? 0) || 0)
  const rate = interval > 0 ? Math.max(1, Math.round(1000 / interval)) : 0
  return { delay, interval, rate }
}

export const modifier_state_of = (keyboard = {}) => ({
  depressed: ((keyboard.shift ? 0x01 : 0) | (keyboard.control ? 0x04 : 0) |
    (keyboard.mod1 ? 0x08 : 0) | (keyboard.mod2 ? 0x10 : 0) | (keyboard.mod3 ? 0x20 : 0) |
    (keyboard.mod4 ? 0x40 : 0) | (keyboard.mod5 ? 0x80 : 0)) >>> 0,
  latched: (keyboard.latchedMods ?? 0) & 0xff,
  locked: (keyboard.lockedMods ?? 0) & 0xff,
  group: (keyboard.group ?? 0) & 0xff,
})

const mod_expr = (model, realMods, vmods) => {
  const names = []
  for (let bit = 0; bit < 8; bit++) if ((realMods & (1 << bit)) !== 0) names.push(MOD_NAMES[bit])
  for (let bit = 0; bit < 16; bit++) {
    if ((vmods & (1 << bit)) !== 0) names.push(model.vmods?.names?.[bit] ?? `VMod${bit}`)
  }
  return names.length === 0 ? 'none' : names.join('+')
}

const type_lines = (model) => model.types.map((type) => {
  const parts = [`type "${type.name}" {`, `modifiers= ${mod_expr(model, type.realMods ?? type.mask, type.vmods ?? 0)};`]
  for (const entry of type.entries) {
    if (entry.active === 0) continue
    parts.push(`map[${mod_expr(model, entry.realMods ?? entry.mask, entry.vmods ?? 0)}]= Level${entry.level + 1};`)
  }
  if (type.entries.length === 0) parts.push('level_name[Level1]= "Any";')
  parts.push('};')
  return parts.join(' ')
})

const keycode_lines = (model) => {
  const lines = [`  minimum = ${KEYCODE_MIN};`, `  maximum = ${KEYCODE_MAX};`]
  for (let code = KEYCODE_MIN; code <= KEYCODE_MAX; code++) lines.push(`  <${key_name(code)}> = ${code};`)
  return lines
}

const group_symbols = (model, key, group) => {
  const type = model.types[key.kt?.[group] ?? 0]
  const levels = Math.max(1, type?.levels ?? (key.groups[group]?.length ?? 1))
  const syms = key.groups[group] ?? []
  return Array.from({ length: levels }, (_, level) => syms[level] ?? 0)
}

const symbol_lines = (model) => {
  const lines = []
  for (let code = KEYCODE_MIN; code <= KEYCODE_MAX; code++) {
    const key = model.keys.get(code)
    if (key === undefined) continue
    const groups = Math.max(1, key.groupCount ?? 1)
    if (groups === 1) {
      const type = model.types[key.kt?.[0] ?? 0]?.name ?? 'ONE_LEVEL'
      const values = group_symbols(model, key, 0)
      lines.push(`  key <${key_name(code)}> { type[Group1] = "${type}", [ ${values.map(symbol_text).join(', ')} ] };`)
      continue
    }
    const declarations = []
    for (let group = 0; group < groups; group++) {
      const type = model.types[key.kt?.[group] ?? 0]?.name ?? 'ONE_LEVEL'
      const values = group_symbols(model, key, group)
      declarations.push(`type[Group${group + 1}]= "${type}"`)
      declarations.push(`symbols[Group${group + 1}]= [ ${values.map(symbol_text).join(', ')} ]`)
    }
    lines.push(`  key <${key_name(code)}> {`)
    lines.push(`    ${declarations.join(',\n    ')}`)
    lines.push('  };')
  }
  return lines
}

const modifier_lines = (model) => {
  const map = model.modmap ?? {}
  return ['shift', 'lock', 'control', 'mod1', 'mod2', 'mod3', 'mod4', 'mod5']
    .map((name) => [MODIFIER_NAMES_XKB[name], map[name] ?? []])
    .filter(([, codes]) => codes.length > 0)
    .map(([name, codes]) => `  modifier_map ${name} { ${codes.map((code) => `<${key_name(code)}>`).join(', ')} };`)
}

export const build_keymap = (state = {}) => {
  const model = model_of(state)
  const lines = [
    'xkb_keymap {',
    'xkb_keycodes "dominux" {',
    ...keycode_lines(model),
    '};',
    'xkb_types "dominux" {',
    ...type_lines(model),
    '};',
    'xkb_compatibility "dominux" {',
    ...INTERPRETATIONS,
    '};',
    'xkb_symbols "dominux" {',
    ...symbol_lines(model),
    ...modifier_lines(model),
    '};',
    '};',
    '',
  ]
  return lines.join('\n')
}
