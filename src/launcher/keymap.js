import { create_composer, keysym_utf8 } from 'rt:x11/server/ext/xkb-compose.js'
const SHIFT = 0x01, MOD5 = 0x80
export const keysym_for = (mapping, keycode, state = 0) => {
  const { per, keysyms, first } = mapping
  if (per <= 0) return 0
  const column = ((state & SHIFT) !== 0 ? 1 : 0) | ((state & MOD5) !== 0 ? 2 : 0)
  return keysyms[(keycode - first) * per + Math.min(column, per - 1)] ?? 0
}
export const keysym_text = (keysym) => keysym_utf8(keysym)
export const key_message = (mapping, event) => {
  const keyval = keysym_for(mapping, event.keycode, event.state)
  return { type: 'key', keyval, state: event.state, text: keysym_text(keyval) }
}
export const create_key_translator = () => {
  const composer = create_composer()
  return {
    reset: () => composer.reset(),
    key(mapping, event) {
      const keyval = keysym_for(mapping, event.keycode, event.state)
      return { type: 'key', keyval, state: event.state, text: composer.feed(keyval) ?? '' }
    },
  }
}
