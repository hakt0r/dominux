export const KEYVAL = Object.freeze({
  RETURN: 0xff0d,
  KP_ENTER: 0xff8d,
  TAB: 0xff09,
  LEFT_TAB: 0xfe20,
  BACKSPACE: 0xff08,
  ESCAPE: 0xff1b,
  LEFT: 0xff51,
  UP: 0xff52,
  RIGHT: 0xff53,
  DOWN: 0xff54,
  F10: 0xffc7,
})
const SHIFT = 1, CONTROL = 4, MOD1 = 8
const printable = (text) => [...String(text ?? '')].filter((character) => character >= ' ' && character !== '\u007f')
const FIXED = new Map([
  [KEYVAL.RETURN, { type: 'submit' }],
  [KEYVAL.KP_ENTER, { type: 'submit' }],
  [KEYVAL.BACKSPACE, { type: 'backspace' }],
  [KEYVAL.ESCAPE, { type: 'escape' }],
  [KEYVAL.LEFT, { type: 'session', delta: -1 }],
  [KEYVAL.RIGHT, { type: 'session', delta: 1 }],
  [KEYVAL.UP, { type: 'move', delta: -1 }],
  [KEYVAL.DOWN, { type: 'move', delta: 1 }],
  [KEYVAL.LEFT_TAB, { type: 'user', delta: -1 }],
  [KEYVAL.F10, { type: 'power' }],
])
export const key_event = (message = {}) => {
  const keyval = Number(message.keyval), state = Number(message.state) || 0
  if (keyval === KEYVAL.TAB) return { type: 'user', delta: (state & SHIFT) !== 0 ? -1 : 1 }
  const fixed = FIXED.get(keyval)
  if (fixed !== undefined) return { ...fixed }
  if ((state & (CONTROL | MOD1)) !== 0) return null
  const text = printable(message.text).join('')
  return text === '' ? null : { type: 'char', text }
}
