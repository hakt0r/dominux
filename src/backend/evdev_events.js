// evdev_events — pure evdev translation: key/button mapping, wheel detents,
// touch and MT state, capability classification and absolute/relative pointer
// math. The I/O side lives in evdev.js.

import { evdev_to_xkeycode, KEYCODE_MAX } from '../server/keymap.js'

export const EV_SYN = 0
export const EV_KEY = 1
export const EV_REL = 2
export const EV_ABS = 3
export const EV_REP = 20
export const SYN_REPORT = 0
export const SYN_DROPPED = 3
export const REL_X = 0
export const REL_Y = 1
export const REL_HWHEEL = 6
export const REL_WHEEL = 8
export const ABS_X = 0
export const ABS_Y = 1
export const ABS_MT_POSITION_X = 0x35
export const ABS_MT_POSITION_Y = 0x36
const ABS_MT_SLOT = 0x2f
export const ABS_MT_TRACKING_ID = 0x39

export const TOUCHPAD_SENSITIVITY = 1.25
const KEYCODE_LIMIT = KEYCODE_MAX - 8

// INPUT_PROP_DIRECT marks a touchscreen (absolute to the panel). A pointer
// device with absolute axes is a touchpad, whose deltas must stay relative.
const INPUT_PROP_POINTER = 0x00
const INPUT_PROP_DIRECT = 0x01

const BTN_LEFT = 0x110
const BTN_TOOL_FINGER = 0x145
const BTN_TOUCH = 0x14a
const TAP_MS = 180
const TAP_FINGERS = 2
const TAP_SLOP_DIVISOR = 100

const BUTTONS = new Map([
  [0x110, 1], [0x111, 3], [0x112, 2], [0x113, 8], [0x114, 9], [0x115, 9], [0x116, 8],
])
const WHEEL_BUTTONS = new Map([
  [REL_WHEEL, { positive: 4, negative: 5 }],
  [REL_HWHEEL, { positive: 7, negative: 6 }],
])

export const EMPTY_ABS = Object.freeze({ x: null, y: null, xCode: null, yCode: null, mt: false, tracking: false })
const EMPTY_CAPS = Object.freeze({ keyboard: false, pointer: false, touch: false, left: false, relative: false })

export const has_bit = (bytes, bit) => (bytes[bit >> 3] & (1 << (bit & 7))) !== 0
const clamp = (value, low, high) => Math.max(low, Math.min(high, value))

export const scale_float = (value, minimum, maximum, extent) => {
  if (maximum <= minimum || extent <= 1) return 0
  return ((value - minimum) * (extent - 1)) / (maximum - minimum)
}

export const scale = (value, minimum, maximum, extent) =>
  Math.round(scale_float(value, minimum, maximum, extent))

// X LED masks put Caps Lock at bit 0 and Num Lock at bit 1; evdev
// (linux/input-event-codes.h) puts LED_NUML at 0 and LED_CAPSL at 1. Scroll Lock
// and the remaining indicators share bit positions.
const swap_lock_bits = (mask) => (mask & ~0x03) | ((mask & 0x01) << 1) | ((mask & 0x02) >> 1)

export const leds_from_evdev = (mask) => swap_lock_bits(mask)
export const leds_to_evdev = (mask) => swap_lock_bits(mask)
export const x_keycode = (code) => (code <= KEYCODE_LIMIT ? evdev_to_xkeycode(code) : null)

export const create_device = (fields = {}) => {
  const abs = fields.abs ?? EMPTY_ABS
  const caps = { ...EMPTY_CAPS, ...(fields.caps ?? {}) }
  const direct = fields.direct === true
  const leds = fields.leds ?? 0
  return {
    fd: fields.fd ?? -1, path: fields.path ?? '', name: fields.name ?? '',
    abs, caps, keys: fields.keys ?? new Set(), rep: fields.rep ?? null, direct,
    width: fields.width ?? 1280, height: fields.height ?? 800,
    useAbs: abs.x !== null && abs.y !== null && (direct || caps.relative !== true),
    dx: 0, dy: 0, absX: abs.x?.value ?? 0, absY: abs.y?.value ?? 0,
    moved: false, lastX: null, lastY: null, slot: 0, mtSlot: null,
    dropped: false, applied: false, leds, lastLeds: leds,
    active: new Set(), tap: null, touching: false,
  }
}

export const capabilities = (key_bytes, rel_bytes) => {
  const relative = rel_bytes !== null && (has_bit(rel_bytes, REL_X) || has_bit(rel_bytes, REL_Y))
  if (key_bytes === null) return { ...EMPTY_CAPS, relative }
  const keyboard = [1, 2, 14, 28, 57, 0x71].some((code) => has_bit(key_bytes, code))
  const buttons = [...BUTTONS.keys()].filter((code) => has_bit(key_bytes, code)).length
  const touch = has_bit(key_bytes, BTN_TOUCH)
  return { keyboard, pointer: buttons > 0 || touch, touch, left: has_bit(key_bytes, BTN_LEFT), relative }
}

export const is_direct = (props, abs, caps) =>
  (props !== null && has_bit(props, INPUT_PROP_DIRECT)) ||
  (props !== null && !has_bit(props, INPUT_PROP_POINTER) && caps.touch && !caps.left && !caps.relative) ||
  (props === null && caps.touch && !caps.left && !caps.relative && abs.x !== null)

const primary_slot = (device) => device.mtSlot ?? 0
const in_primary_slot = (device) => !device.abs.mt || device.slot === primary_slot(device)
const is_x_axis = (device, code) => code === device.abs.xCode && in_primary_slot(device)
const is_y_axis = (device, code) => code === device.abs.yCode && in_primary_slot(device)

const tracks_touch = (device) => device.caps.touch || device.abs.mt || device.abs.tracking === true
const touch_active = (device) => device.touching || device.active.size > 0
const in_range = (axis, value) => value >= axis.minimum && value <= axis.maximum

const wheel_events = (event, time) => {
  const wheel = WHEEL_BUTTONS.get(event.code)
  const count = Math.min(Math.abs(event.value), 32)
  if (count === 0) return []
  const number = event.value > 0 ? wheel.positive : wheel.negative
  const pair = [
    { type: 'button', button: number, pressed: true, time },
    { type: 'button', button: number, pressed: false, time },
  ]
  return Array.from({ length: count }, () => pair).flat()
}

const forget_anchor = (device) => {
  device.lastX = null
  device.lastY = null
}

const touch_button = (device, pressed, time) => {
  forget_anchor(device)
  device.moved = false
  device.touching = pressed
  return device.direct ? [{ type: 'button', button: 1, pressed, time }] : []
}

const tap_slop = (device) => {
  const axis = device.abs.x
  if (axis === null) return 4
  return Math.max(4, Math.round((axis.maximum - axis.minimum) / TAP_SLOP_DIVISOR))
}

const tap_begin = (device, time) => {
  if (device.tap !== null) return
  device.tap = { time, x: null, y: null, moved: false, fingers: 0 }
}

const tap_move = (device, axis, value) => {
  const tap = device.tap
  if (tap[axis] === null) {
    tap[axis] = value
    return
  }
  if (Math.abs(value - tap[axis]) > tap_slop(device)) tap.moved = true
}

const tap_cancel = (device) => {
  if (device.tap !== null) device.tap.moved = true
}

const tap_release = (device, time) => {
  const tap = device.tap
  device.tap = null
  if (tap === null || tap.moved || tap.fingers > TAP_FINGERS || time - tap.time > TAP_MS) return []
  const button = tap.fingers >= 2 ? 3 : 1
  return [
    { type: 'button', button, pressed: true, time },
    { type: 'button', button, pressed: false, time },
  ]
}

const touch_down = (device, primary, time) => {
  tap_begin(device, time)
  device.active.add(device.slot)
  device.moved = false
  device.tap.fingers = Math.max(device.tap.fingers, device.active.size)
  if (!primary || (device.mtSlot !== null && device.slot !== device.mtSlot)) return []
  device.mtSlot = device.slot
  forget_anchor(device)
  return device.direct && !device.caps.touch ? [{ type: 'button', button: 1, pressed: true, time }] : []
}

const touch_up = (device, primary, time) => {
  device.active.delete(device.slot)
  if (primary) {
    device.mtSlot = null
    device.moved = false
    forget_anchor(device)
  }
  if (device.active.size > 0) return []
  if (device.direct) return primary && !device.caps.touch ? [{ type: 'button', button: 1, pressed: false, time }] : []
  return tap_release(device, time)
}

const touch_tracking = (device, event, time) => {
  const primary = device.slot === primary_slot(device)
  return event.value >= 0 ? touch_down(device, primary, time) : touch_up(device, primary, time)
}

const translate_rel = (device, event, time) => {
  if (WHEEL_BUTTONS.has(event.code)) return wheel_events(event, time)
  if (device.useAbs) return []
  if (event.code === REL_X) device.dx += event.value
  if (event.code === REL_Y) device.dy += event.value
  return []
}

const translate_abs = (device, event, time) => {
  if (event.code === ABS_MT_SLOT) {
    device.slot = event.value
    return []
  }
  if (event.code === ABS_MT_TRACKING_ID) return touch_tracking(device, event, time)
  if (!device.useAbs) return []
  if (tracks_touch(device) && !touch_active(device)) return []
  const xAxis = is_x_axis(device, event.code)
  const yAxis = is_y_axis(device, event.code)
  if (xAxis && !in_range(device.abs.x, event.value)) return []
  if (yAxis && !in_range(device.abs.y, event.value)) return []
  if (xAxis) device.absX = event.value
  if (yAxis) device.absY = event.value
  if (!xAxis && !yAxis) return []
  device.moved = true
  if (device.tap !== null) tap_move(device, xAxis ? 'x' : 'y', event.value)
  return []
}

const translate_key = (device, event, time) => {
  if (event.code === BTN_TOUCH) return touch_button(device, event.value !== 0, time)
  if (event.code === BTN_TOOL_FINGER) {
    device.touching = event.value !== 0
    device.moved = false
    forget_anchor(device)
    return []
  }
  if (BUTTONS.has(event.code)) {
    if (event.value !== 0) tap_cancel(device)
    return [{ type: 'button', button: BUTTONS.get(event.code), pressed: event.value !== 0, time }]
  }
  const keycode = x_keycode(event.code)
  if (keycode === null || event.value === 2) return []
  return [{ type: 'key', keycode, pressed: event.value !== 0, time }]
}

export const translate = (device, event) => {
  const time = event.sec * 1000 + Math.floor(event.usec / 1000)
  if (event.type === EV_REL) return translate_rel(device, event, time)
  if (event.type === EV_ABS) return translate_abs(device, event, time)
  if (event.type === EV_KEY) return translate_key(device, event, time)
  return []
}

const direct_motion = (device, time) => {
  const x = clamp(scale(device.absX, device.abs.x.minimum, device.abs.x.maximum, device.width), 0, device.width - 1)
  const y = clamp(scale(device.absY, device.abs.y.minimum, device.abs.y.maximum, device.height), 0, device.height - 1)
  return { type: 'motion', x, y, time }
}

const seed_anchor = (device, x, y) => {
  device.lastX = x
  device.lastY = y
  return null
}

const touchpad_motion = (device, pointer, time) => {
  const x = scale_float(device.absX, device.abs.x.minimum, device.abs.x.maximum, device.width)
  const y = scale_float(device.absY, device.abs.y.minimum, device.abs.y.maximum, device.height)
  if (device.lastX === null || device.lastY === null) return seed_anchor(device, x, y)
  const dx = Math.round((x - device.lastX) * TOUCHPAD_SENSITIVITY)
  const dy = Math.round((y - device.lastY) * TOUCHPAD_SENSITIVITY)
  const jumped = Math.abs(dx) > device.width / 2 || Math.abs(dy) > device.height / 2
  device.lastX = x
  device.lastY = y
  if (jumped || (dx === 0 && dy === 0)) return null
  const px = clamp(pointer.x + dx, 0, device.width - 1)
  const py = clamp(pointer.y + dy, 0, device.height - 1)
  return { type: 'motion', x: px, y: py, time }
}

const absolute_motion = (device, pointer, time) => {
  device.moved = false
  if (!device.direct) return touchpad_motion(device, pointer, time)
  if (tracks_touch(device) && !touch_active(device)) return null
  return direct_motion(device, time)
}

export const motion_event = (device, pointer, time) => {
  if (device.useAbs && device.moved) return absolute_motion(device, pointer, time)
  if (device.dx === 0 && device.dy === 0) return null
  const x = clamp(pointer.x + device.dx, 0, device.width - 1)
  const y = clamp(pointer.y + device.dy, 0, device.height - 1)
  device.dx = 0
  device.dy = 0
  return { type: 'motion', x, y, time }
}
