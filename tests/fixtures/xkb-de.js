import { KEYCODE_MAX, KEYCODE_MIN, KEYSYM } from 'rt:x11/server/keymap.js'
import {
  attach_modifiers,
  create_type_registry,
  default_indicators,
  finalize_model,
  key_record,
  standard_compat,
} from 'rt:x11/server/ext/xkb-model.js'

const ALPHA4 = [[0, 3], [1, 2], [128, 131], [129, 130]]
const ALPHA2 = [[0, 3], [1, 2]]
const FOUR = [[0], [1], [128], [129]]
const TWO = [[0], [1]]
const ONE = [[0]]

const KEY_DEFS = [
  [10, [[0x31, 0x21, 0, 0], [0x31, 0x21]], [ALPHA2, TWO]],
  [20, [[0xdf, 0x3f, 0x5c, 0xbf], [0x2d, 0x5f]], [ALPHA4, TWO]],
  [21, [[0xfe51, 0x3d, 0xb4, 0], [0x3d, 0x2b]], [ALPHA4, TWO]],
  [26, [[0x65, 0x45, 0x20ac, 0], [0x65, 0x45]], [ALPHA4, ALPHA2]],
  [34, [[0xfc, 0xdc], [0x5b, 0x7b]], [ALPHA2, TWO]],
  [37, [[KEYSYM.Control_L]], [ONE]],
  [38, [[0x61, 0x41, 0xe6, 0xc6], [0x61, 0x41]], [ALPHA4, ALPHA2]],
  [47, [[0xf6, 0xd6, 0xfe57, 0xfe58], [0x3b, 0x3a]], [ALPHA4, TWO]],
  [48, [[0xe4, 0xc4, 0xfe52, 0xfe5a], [0x27, 0x22]], [ALPHA4, TWO]],
  [50, [[KEYSYM.Shift_L]], [ONE]],
  [64, [[KEYSYM.Alt_L]], [ONE]],
  [66, [[KEYSYM.Caps_Lock]], [ONE]],
  [77, [[KEYSYM.Num_Lock]], [ONE]],
  [78, [[KEYSYM.Scroll_Lock]], [ONE]],
  [94, [[0x3c, 0x3e, 0x7c, 0xa6], [0x3c, 0x3e]], [FOUR, TWO]],
  [108, [[KEYSYM.ISO_Level3_Shift]], [ONE]],
  [109, [[KEYSYM.ISO_Next_Group]], [ONE]],
  [133, [[KEYSYM.Super_L]], [ONE]],
]

export const de_model = () => {
  const registry = create_type_registry()
  const keys = new Map()
  const defined = new Map(KEY_DEFS.map((entry) => [entry[0], entry]))
  for (let code = KEYCODE_MIN; code <= KEYCODE_MAX; code++) {
    const entry = defined.get(code)
    if (entry === undefined) {
      keys.set(code, key_record({ code, groups: [[0]], levelMasks: [ONE], registry }))
      continue
    }
    keys.set(code, key_record({ code, groups: entry[1], levelMasks: entry[2], registry }))
  }
  const model = {
    rules: 'evdev',
    model: 'pc105',
    layout: 'de',
    variant: 'deadacute',
    options: '',
    groups: 2,
    groupNames: ['German (dead acute)', 'English (US)'],
    types: registry.types,
    keys,
    modmap: null,
    vmods: null,
    compat: standard_compat(2),
    indicators: default_indicators(),
    width: 4,
  }
  attach_modifiers(model)
  return finalize_model(model)
}
