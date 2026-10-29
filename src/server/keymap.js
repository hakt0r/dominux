// keymap — a US layout in X keycode space (evdev code + 8), enough for a
// desktop bring-up. The client sees this through GetKeyboardMapping/XKB.

export const KEYSYM = Object.freeze({
  NoSymbol: 0,
  Escape: 0xff1b,
  Return: 0xff0d,
  Tab: 0xff09,
  BackSpace: 0xff08,
  space: 0x20,
  Shift_L: 0xffe1,
  Shift_R: 0xffe2,
  Control_L: 0xffe3,
  Control_R: 0xffe4,
  Alt_L: 0xffe9,
  Alt_R: 0xffea,
  Super_L: 0xffeb,
  Super_R: 0xffec,
  Menu: 0xff67,
  Caps_Lock: 0xffe5,
  Num_Lock: 0xff7f,
  Scroll_Lock: 0xff14,
  Delete: 0xffff,
  Insert: 0xff63,
  Home: 0xff50,
  End: 0xff57,
  Prior: 0xff55,
  Next: 0xff56,
  Left: 0xff51,
  Up: 0xff52,
  Right: 0xff53,
  Down: 0xff54,
  F1: 0xffbe,
  KP_Enter: 0xff8d,
  KP_Multiply: 0xffaa,
  KP_Divide: 0xffaf,
  Print: 0xff61,
  Pause: 0xff13,
})

const LATIN = {
  '1': [0x31, 0x21], '2': [0x32, 0x40], '3': [0x33, 0x23], '4': [0x34, 0x24],
  '5': [0x35, 0x25], '6': [0x36, 0x5e], '7': [0x37, 0x26], '8': [0x38, 0x2a],
  '9': [0x39, 0x28], '0': [0x30, 0x29],
  q: [0x71, 0x51], w: [0x77, 0x57], e: [0x65, 0x45], r: [0x72, 0x52],
  t: [0x74, 0x54], y: [0x79, 0x59], u: [0x75, 0x55], i: [0x69, 0x49],
  o: [0x6f, 0x4f], p: [0x70, 0x50], '[': [0x5b, 0x7b], ']': [0x5d, 0x7d],
  a: [0x61, 0x41], s: [0x73, 0x53], d: [0x64, 0x44], f: [0x66, 0x46],
  g: [0x67, 0x47], h: [0x68, 0x48], j: [0x6a, 0x4a], k: [0x6b, 0x4b],
  l: [0x6c, 0x4c], ';': [0x3b, 0x3a], "'": [0x27, 0x22], '`': [0x60, 0x7e],
  '\\': [0x5c, 0x7c], z: [0x7a, 0x5a], x: [0x78, 0x58], c: [0x63, 0x43],
  v: [0x76, 0x56], b: [0x62, 0x42], n: [0x6e, 0x4e], m: [0x6d, 0x4d],
  ',': [0x2c, 0x3c], '.': [0x2e, 0x3e], '/': [0x2f, 0x3f], ' ': [0x20, 0x20],
  '-': [0x2d, 0x5f], '=': [0x3d, 0x2b],
}

const rows = (start, keys, put) => keys.forEach((key, index) => put(start + index, ...LATIN[key]))

function build_table() {
  const table = new Map()
  const put = (code, normal, shifted = normal) => table.set(code, [normal, shifted])
  put(9, KEYSYM.Escape)
  rows(10, ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-', '='], put)
  put(22, KEYSYM.BackSpace); put(23, KEYSYM.Tab)
  rows(24, ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p', '[', ']'], put)
  put(36, KEYSYM.Return); put(37, KEYSYM.Control_L)
  rows(38, ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l', ';', "'", '`'], put)
  put(50, KEYSYM.Shift_L); put(51, ...LATIN['\\'])
  rows(52, ['z', 'x', 'c', 'v', 'b', 'n', 'm', ',', '.', '/'], put)
  put(62, KEYSYM.Shift_R); put(63, KEYSYM.KP_Multiply); put(64, KEYSYM.Alt_L)
  put(65, KEYSYM.space); put(66, KEYSYM.Caps_Lock)
  for (let i = 0; i < 10; i++) put(67 + i, KEYSYM.F1 + i)
  put(77, KEYSYM.Num_Lock); put(78, KEYSYM.Scroll_Lock)
  put(95, KEYSYM.F1 + 10); put(96, KEYSYM.F1 + 11)
  put(104, KEYSYM.KP_Enter); put(105, KEYSYM.Control_R); put(106, KEYSYM.KP_Divide)
  put(107, KEYSYM.Print); put(108, KEYSYM.Alt_R); put(109, 0xff0a)
  put(110, KEYSYM.Home); put(111, KEYSYM.Up); put(112, KEYSYM.Prior); put(113, KEYSYM.Left)
  put(114, KEYSYM.Right); put(115, KEYSYM.End); put(116, KEYSYM.Down); put(117, KEYSYM.Next)
  put(118, KEYSYM.Insert); put(119, KEYSYM.Delete); put(127, KEYSYM.Pause)
  put(133, KEYSYM.Super_L); put(134, KEYSYM.Super_R); put(135, KEYSYM.Menu)
  return table
}

export const TABLE = build_table()

export const symbols_for = (keycode) => TABLE.get(keycode) ?? [0, 0]

/** Flatten the map into the `keysyms-per-keycode` reply array. */
export const keyboard_mapping = (first, count, per = 2) => {
  const out = new Uint32Array(count * per)
  for (let i = 0; i < count; i++) {
    const pair = symbols_for(first + i)
    for (let j = 0; j < per; j++) out[i * per + j] = pair[j] ?? 0
  }
  return out
}

export const modifier_map = () => {
  const keycodes = (codes) => Uint8Array.from(codes)
  return {
    shift: keycodes([50, 62]),
    lock: keycodes([66]),
    control: keycodes([37, 105]),
    mod1: keycodes([64, 108]),
    mod2: keycodes([77]),
    mod3: keycodes([]),
    mod4: keycodes([133, 134]),
    mod5: keycodes([78]),
  }
}
