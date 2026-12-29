import { is_toggle_key, MOD4_MASK } from './hotkey.js'
export const KEYVAL = Object.freeze({
  RETURN: 0xff0d,
  KP_ENTER: 0xff8d,
  TAB: 0xff09,
  LEFT_TAB: 0xfe20,
  BACKSPACE: 0xff08,
  ESCAPE: 0xff1b,
  UP: 0xff52,
  DOWN: 0xff54,
  LEFT: 0xff51,
  RIGHT: 0xff53,
  HOME: 0xff50,
  END: 0xff57,
  PAGE_UP: 0xff55,
  PAGE_DOWN: 0xff56,
})
const SHIFT = 1, CONTROL = 4, MOD1 = 8, PAGE = 5
const FIXED = new Map([
  [KEYVAL.RETURN, { type: 'run' }],
  [KEYVAL.KP_ENTER, { type: 'run' }],
  [KEYVAL.BACKSPACE, { type: 'backspace' }],
  [KEYVAL.ESCAPE, { type: 'dismiss' }],
  [KEYVAL.UP, { type: 'step', delta: -1 }],
  [KEYVAL.DOWN, { type: 'step', delta: 1 }],
  [KEYVAL.PAGE_UP, { type: 'step', delta: -PAGE }],
  [KEYVAL.PAGE_DOWN, { type: 'step', delta: PAGE }],
  [KEYVAL.LEFT_TAB, { type: 'prev' }],
  [KEYVAL.LEFT, { type: 'prev' }],
  [KEYVAL.RIGHT, { type: 'next' }],
  [KEYVAL.HOME, { type: 'select', index: 0 }],
  [KEYVAL.END, { type: 'select', index: Number.MAX_SAFE_INTEGER }],
])
export const key_event = (message = {}) => {
  const keyval = Number(message.keyval),
    state = Number(message.state) || 0,
    text = typeof message.text === 'string' ? message.text : ''
  if (is_toggle_key(keyval, state)) return { type: 'toggle' }
  if (keyval === KEYVAL.TAB) return { type: (state & SHIFT) !== 0 ? 'prev' : 'next' }
  const fixed = FIXED.get(keyval)
  if (fixed !== undefined) return { ...fixed }
  if ((state & (CONTROL | MOD1 | MOD4_MASK)) !== 0) return null
  return text === '' ? null : { type: 'append', text }
}
