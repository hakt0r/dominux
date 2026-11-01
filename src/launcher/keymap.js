// keymap — a core X keymap reduced to what the launcher types. Pure: the
// surface hands over a keycode, this hands back a keysym and its text.

const SHIFT = 1

export const keysym_for = (mapping, keycode, state = 0) => {
  const { per, keysyms, first } = mapping
  if (per <= 0) return 0
  const column = (state & SHIFT) !== 0 ? 1 : 0
  const index = (keycode - first) * per + Math.min(column, per - 1)
  return keysyms[index] ?? 0
}

export const keysym_text = (keysym) => {
  if (keysym >= 0x20 && keysym <= 0x7e) return String.fromCharCode(keysym)
  if (keysym >= 0xa0 && keysym <= 0xff) return String.fromCharCode(keysym)
  if (keysym >= 0x01000100 && keysym <= 0x0110ffff) return String.fromCodePoint(keysym - 0x01000000)
  return ''
}

export const key_message = (mapping, event) => ({
  type: 'key',
  keyval: keysym_for(mapping, event.keycode, event.state),
  state: event.state,
  text: keysym_text(keysym_for(mapping, event.keycode, event.state)),
})
