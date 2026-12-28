import { repeat_key } from '../input.js'
import { master_pairs } from '../input/state.js'
import { IDLE_WAIT_MS } from './constants.js'
const repeat_timers_of = (state, pair) => {
  const keyboard = pair == null ? state.input.keyboard : pair.keyboard
  return keyboard?.repeatTimers ?? (pair == null ? state.input.repeatTimers ?? null : null)
}
const repeat_keyboard = (state, pair, now) => {
  const keyboard = pair == null ? state.input.keyboard : pair.keyboard
  const timers = repeat_timers_of(state, pair)
  if (timers === null) return
  if (keyboard.repeatEnabled === false) {
    timers.clear()
    return
  }
  const keysDown = keyboard.keysDown ?? state.input.keysDown, interval = 1000 / keyboard.repeatRate
  for (const [keycode, due] of timers) {
    if (keysDown !== undefined && !keysDown.has(keycode)) {
      timers.delete(keycode)
      continue
    }
    if (now < due) continue
    repeat_key(state, keycode, now, pair)
    timers.set(keycode, now + interval)
  }
}
export const pump_repeat = (state, now) => {
  for (const pair of master_pairs(state)) repeat_keyboard(state, pair, now)
}
export const repeat_timeout = (state, now) => {
  let next = IDLE_WAIT_MS
  for (const pair of master_pairs(state)) {
    const timers = repeat_timers_of(state, pair)
    if (timers === null) continue
    for (const due of timers.values()) next = Math.min(next, due - now)
  }
  return Math.max(0, Math.floor(next))
}
