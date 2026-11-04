// keys — GDK key events, as the popup reports them, mapped to the launcher's
// semantic events. Pure: keyval and modifiers in, one event or null out.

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

const CONTROL = 4
const MOD1 = 8
const SHIFT = 1
const PAGE = 5

export const key_event = (message = {}) => {
  const keyval = Number(message.keyval)
  const state = Number(message.state) || 0
  const text = typeof message.text === 'string' ? message.text : ''
  if (keyval === KEYVAL.RETURN || keyval === KEYVAL.KP_ENTER) return { type: 'run' }
  if (keyval === KEYVAL.TAB) return (state & SHIFT) !== 0 ? { type: 'prev' } : { type: 'next' }
  if (keyval === KEYVAL.LEFT_TAB) return { type: 'prev' }
  if (keyval === KEYVAL.BACKSPACE) return { type: 'backspace' }
  if (keyval === KEYVAL.ESCAPE) return { type: 'dismiss' }
  if (keyval === KEYVAL.UP) return { type: 'step', delta: -1 }
  if (keyval === KEYVAL.DOWN) return { type: 'step', delta: 1 }
  if (keyval === KEYVAL.PAGE_UP) return { type: 'step', delta: -PAGE }
  if (keyval === KEYVAL.PAGE_DOWN) return { type: 'step', delta: PAGE }
  if (keyval === KEYVAL.LEFT) return { type: 'prev' }
  if (keyval === KEYVAL.RIGHT) return { type: 'next' }
  if (keyval === KEYVAL.HOME) return { type: 'select', index: 0 }
  if (keyval === KEYVAL.END) return { type: 'select', index: Number.MAX_SAFE_INTEGER }
  if ((state & (CONTROL | MOD1)) !== 0) return null
  if (text === '') return null
  return { type: 'append', text }
}
