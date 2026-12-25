// touchpad — tap/click arbitration, clickpad software buttons, two-finger
// scroll and multi-finger gestures. Pure functions over the device record;
// evdev_events.js owns the event shapes.

import { evdev_to_xkeycode } from 'rt:x11/server/keymap.js'

export const TOUCHPAD_SENSITIVITY = 1.25

export const TAP_MS = 180
export const TAP_FINGERS = 3
const TAP_SLOP_DIVISOR = 100
const TAP_SLOP_MIN = 4

export const SCROLL_FINGERS = 2
export const SWIPE_FINGERS = 3
export const SCROLL_UNITS_PER_DETENT = 80
export const SWIPE_UNITS_PER_DETENT = 180
export const PINCH_UNITS_PER_DETENT = 60
const PINCH_DOMINANCE = 1.4
const GESTURE_TAP_SLOP = 4

export const CONTROL_KEYCODE = evdev_to_xkeycode(29)

export const create_gesture = () => ({ anchor: null, scrollX: 0, scrollY: 0, pinch: 0 })

export const gesture_reset = (device) => {
  device.gesture = create_gesture()
}

export const tap_slop = (device) => {
  const axis = device.abs.x
  if (axis === null) return TAP_SLOP_MIN
  return Math.max(TAP_SLOP_MIN, Math.round((axis.maximum - axis.minimum) / TAP_SLOP_DIVISOR))
}

export const tap_begin = (device, time) => {
  if (device.tap !== null) return
  device.tap = { time, x: null, y: null, moved: false, fingers: 0 }
}

export const tap_move = (device, axis, value) => {
  const tap = device.tap
  if (tap === null) return
  if (tap[axis] === null) {
    tap[axis] = value
    return
  }
  if (Math.abs(value - tap[axis]) > tap_slop(device)) tap.moved = true
}

export const tap_cancel = (device) => {
  if (device.tap !== null) device.tap.moved = true
}

export const tap_fingers = (device) => {
  if (device.tap !== null) device.tap.fingers = Math.max(device.tap.fingers, finger_count(device))
}

export const tap_release = (device, time) => {
  const tap = device.tap
  device.tap = null
  if (tap === null || tap.moved || tap.fingers > TAP_FINGERS) return []
  if (time - tap.time > TAP_MS) return []
  const button = clickpad_button(tap.fingers)
  return [
    { type: 'button', button, pressed: true, time },
    { type: 'button', button, pressed: false, time },
  ]
}

export const clickpad_button = (fingers) => {
  if (fingers >= 3) return 2
  if (fingers === 2) return 3
  return 1
}

const live_slots = (device) =>
  device.slots.filter((slot, index) => slot !== null && slot !== undefined && slot.id !== null &&
    device.active.has(index) && slot.px !== null && slot.py !== null)

export const contact_count = (device) => live_slots(device).length

export const finger_count = (device) =>
  device.toolFingers > 0 ? device.toolFingers : device.active.size

export const live_count = (device) =>
  device.toolFingers > 0 ? device.toolFingers : live_slots(device).length

const centroid = (slots) => ({
  x: slots.reduce((sum, slot) => sum + slot.x, 0) / slots.length,
  y: slots.reduce((sum, slot) => sum + slot.y, 0) / slots.length,
})

const spread_of = (slots, center) =>
  slots.reduce((sum, slot) => sum + Math.hypot(slot.x - center.x, slot.y - center.y), 0) / slots.length

const clear_gesture = (device) => {
  const state = device.gesture
  if (state.anchor !== null || state.scrollX !== 0 || state.scrollY !== 0 || state.pinch !== 0) gesture_reset(device)
  return []
}

const wheel_update = (device, horizontal, vertical, scrollX = 0, scrollY = 0) => {
  if (horizontal === 0 && vertical === 0 && scrollX === 0 && scrollY === 0) return []
  if (horizontal !== 0 || vertical !== 0) tap_cancel(device)
  return [{ type: 'gesture', horizontal, vertical, scrollX, scrollY }]
}

const accumulate = (device, axis, delta, units) => {
  const state = device.gesture
  state[axis] += delta
  const steps = Math.trunc(state[axis] / units)
  state[axis] -= steps * units
  return steps
}

const scroll = (device, dx, dy) => {
  const sx = dx * TOUCHPAD_SENSITIVITY
  const sy = dy * TOUCHPAD_SENSITIVITY
  const horizontal = accumulate(device, 'scrollX', sx, SCROLL_UNITS_PER_DETENT)
  const vertical = accumulate(device, 'scrollY', sy, SCROLL_UNITS_PER_DETENT)
  return wheel_update(device, horizontal, vertical, -sx, sy)
}

const swipe = (device, dx, dy) => {
  const horizontal = Math.abs(dx) >= Math.abs(dy)
  const sx = horizontal ? dx * TOUCHPAD_SENSITIVITY : 0
  const sy = horizontal ? 0 : dy * TOUCHPAD_SENSITIVITY
  const side = accumulate(device, 'scrollX', sx, SWIPE_UNITS_PER_DETENT)
  const forward = accumulate(device, 'scrollY', sy, SWIPE_UNITS_PER_DETENT)
  return wheel_update(device, side, forward)
}

const pinch = (device, delta) => {
  const state = device.gesture
  state.pinch += delta * TOUCHPAD_SENSITIVITY
  const detents = Math.trunc(state.pinch / PINCH_UNITS_PER_DETENT)
  if (detents === 0) return []
  state.pinch -= detents * PINCH_UNITS_PER_DETENT
  tap_cancel(device)
  return [{ type: 'pinch', detents }]
}

const move_tap = (device, dx, dy) => {
  if (Math.hypot(dx, dy) > GESTURE_TAP_SLOP) tap_cancel(device)
}

export const track_gesture = (device) => {
  if (device.direct === true) return []
  const wanted = live_count(device)
  const slots = live_slots(device)
  if (wanted < SCROLL_FINGERS || slots.length < SCROLL_FINGERS) return clear_gesture(device)
  const usable = slots.slice(0, wanted)
  const center = centroid(usable)
  const spread = spread_of(usable, center)
  const state = device.gesture
  if (state.anchor === null) {
    state.anchor = { x: center.x, y: center.y, spread }
    return []
  }
  const dx = center.x - state.anchor.x
  const dy = center.y - state.anchor.y
  const changed = spread - state.anchor.spread
  state.anchor = { x: center.x, y: center.y, spread }
  move_tap(device, dx, dy)
  if (Math.abs(changed) > PINCH_DOMINANCE * Math.hypot(dx, dy)) return pinch(device, changed)
  if (usable.length >= SWIPE_FINGERS) return swipe(device, dx, dy)
  return scroll(device, dx, dy)
}
