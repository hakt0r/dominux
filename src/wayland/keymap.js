import { key_name, KEYCODE_MAX, KEYCODE_MIN } from 'rt:x11/server/keymap.js'
import { builtin_model } from 'rt:x11/server/ext/xkb-model.js'
const MOD_NAMES = ['Shift', 'Lock', 'Control', 'Mod1', 'Mod2', 'Mod3', 'Mod4', 'Mod5']
const interpretation = (key, action) => `interpret ${key}+AnyOfOrNone(all) { action = ${action}; };`
const INTERPRETATIONS = Object.freeze([
  ...[
    ['Shift_L', 'SetMods(modifiers=Shift)'],
    ['Shift_R', 'SetMods(modifiers=Shift)'],
    ['Control_L', 'SetMods(modifiers=Control)'],
    ['Control_R', 'SetMods(modifiers=Control)'],
    ['Alt_L', 'SetMods(modifiers=Mod1)'],
    ['Alt_R', 'SetMods(modifiers=Mod1)'],
    ['Super_L', 'SetMods(modifiers=Mod4)'],
    ['Super_R', 'SetMods(modifiers=Mod4)'],
    ['ISO_Level3_Shift', 'SetMods(modifiers=Mod5)'],
  ]
    .map(([key, action]) => interpretation(key, action)),
  ...[
    ['Caps_Lock', 'LockMods(modifiers=Lock)'],
    ['Num_Lock', 'LockMods(modifiers=Mod2)'],
    ['Scroll_Lock', 'LockMods(modifiers=Mod3)'],
    ['ISO_Level3_Lock', 'LockMods(modifiers=Mod5)'],
    ['ISO_Next_Group', 'LockGroup(group=+1)'],
    ['ISO_Prev_Group', 'LockGroup(group=-1)'],
    ['Mode_switch', 'SetGroup(group=+1)'],
  ].map(([key, action]) => interpretation(key, action)),
])
const MODIFIER_NAMES_XKB = Object.freeze({
  shift: 'Shift',
  lock: 'Lock',
  control: 'Control',
  mod1: 'Mod1',
  mod2: 'Mod2',
  mod3: 'Mod3',
  mod4: 'Mod4',
  mod5: 'Mod5',
})
const symbol_text = (value) => `0x${(value >>> 0).toString(16)}`
const model_of = (state) => state.xkb?.model ?? state.keymapModel ?? builtin_model()
export const repeat_info_of = (keyboard = {}) => {
  const delay = Math.max(0, Math.round(Number(keyboard.repeatDelay ?? 0) || 0))
  const interval = Math.max(0, Number(keyboard.repeatInterval ?? 0) || 0)
  return { delay, interval, rate: interval > 0 ? Math.max(1, Math.round(1000 / interval)) : 0 }
}
export const modifier_state_of = (keyboard = {}) => ({
  depressed: ((keyboard.shift ? 0x01 : 0) | (keyboard.control ? 0x04 : 0) | (keyboard.mod1 ? 0x08 : 0) |
    (keyboard.mod2 ? 0x10 : 0) | (keyboard.mod3 ? 0x20 : 0) | (keyboard.mod4 ? 0x40 : 0) |
    (keyboard.mod5 ? 0x80 : 0)) >>> 0,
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
const type_lines = (model) =>
  model.types.map((type) => {
    const parts = [
      `type "${type.name}" {`,
      `modifiers= ${mod_expr(model, type.realMods ?? type.mask, type.vmods ?? 0)};`,
    ]
    for (const entry of type.entries) {
      if (entry.active === 0) continue
      parts.push(`map[${mod_expr(model, entry.realMods ?? entry.mask, entry.vmods ?? 0)}]= Level${entry.level + 1};`)
    }
    if (type.entries.length === 0) parts.push('level_name[Level1]= "Any";')
    parts.push('};')
    return parts.join(' ')
  })
const keycode_lines = () => {
  const lines = [`  minimum = ${KEYCODE_MIN};`, `  maximum = ${KEYCODE_MAX};`]
  for (let code = KEYCODE_MIN; code <= KEYCODE_MAX; code++) lines.push(`  <${key_name(code)}> = ${code};`)
  return lines
}
const group_symbols = (model, key, group) => {
  const levels = Math.max(1, model.types[key.kt?.[group] ?? 0]?.levels ?? (key.groups[group]?.length ?? 1))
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
      lines.push(
        `  key <${key_name(code)}> { type[Group1] = "${type}", [ ${
          group_symbols(model, key, 0).map(symbol_text).join(', ')
        } ] };`,
      )
      continue
    }
    const declarations = []
    for (let group = 0; group < groups; group++) {
      const type = model.types[key.kt?.[group] ?? 0]?.name ?? 'ONE_LEVEL'
      declarations.push(
        `type[Group${group + 1}]= "${type}"`,
        `symbols[Group${group + 1}]= [ ${group_symbols(model, key, group).map(symbol_text).join(', ')} ]`,
      )
    }
    lines.push(`  key <${key_name(code)}> {`, `    ${declarations.join(',\n    ')}`, '  };')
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
  return [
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
  ].join('\n')
}
