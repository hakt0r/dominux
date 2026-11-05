// keys — an X key press reduced to what the sign-in card types. Pure: keyval,
// modifiers and text in, one semantic key or null out.

export const KEYVAL = Object.freeze({
  RETURN: 0xff0d,
  KP_ENTER: 0xff8d,
  TAB: 0xff09,
  LEFT_TAB: 0xfe20,
  BACKSPACE: 0xff08,
  ESCAPE: 0xff1b,
  UP: 0xff52,
  DOWN: 0xff54,
  F10: 0xffc7,
})

const SHIFT = 1
const CONTROL = 4
const MOD1 = 8

const printable = (text) =>
  [...String(text ?? '')].filter((character) => character >= ' ' && character !== '\u007f')

export const key_event = (message = {}) => {
  const keyval = Number(message.keyval)
  const state = Number(message.state) || 0
  if (keyval === KEYVAL.RETURN || keyval === KEYVAL.KP_ENTER) return { type: 'submit' }
  if (keyval === KEYVAL.TAB) return { type: 'user', delta: (state & SHIFT) !== 0 ? -1 : 1 }
  if (keyval === KEYVAL.LEFT_TAB) return { type: 'user', delta: -1 }
  if (keyval === KEYVAL.BACKSPACE) return { type: 'backspace' }
  if (keyval === KEYVAL.ESCAPE) return { type: 'escape' }
  if (keyval === KEYVAL.UP) return { type: 'move', delta: -1 }
  if (keyval === KEYVAL.DOWN) return { type: 'move', delta: 1 }
  if (keyval === KEYVAL.F10) return { type: 'power' }
  if ((state & (CONTROL | MOD1)) !== 0) return null
  const text = printable(message.text).join('')
  return text === '' ? null : { type: 'char', text }
}
