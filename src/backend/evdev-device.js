import { evdev_to_xkeycode, KEYCODE_MAX } from 'rt:x11/server/keymap.js'
import { device_flags, EMPTY_CAPS } from './evdev_caps.js'
import { CONTROL_KEYCODE, create_gesture, track_gesture } from './touchpad.js'
export const EV_SYN = 0, EV_KEY = 1, EV_REL = 2, EV_ABS = 3, EV_REP = 20, SYN_REPORT = 0, SYN_DROPPED = 3, REL_X = 0
export const REL_Y = 1, REL_HWHEEL = 6, REL_WHEEL = 8, REL_WHEEL_HI_RES = 11, REL_HWHEEL_HI_RES = 12, ABS_X = 0
export const ABS_Y = 1, ABS_MT_POSITION_X = 0x35, ABS_MT_POSITION_Y = 0x36
export const ABS_MT_SLOT = 0x2f
export const ABS_MT_TRACKING_ID = 0x39
const KEYCODE_LIMIT = KEYCODE_MAX - 8
export const HI_RES_PER_DETENT = 120
const WHEEL_LIMIT = 32, BTN_TOOL_FINGER = 0x145, BTN_TOOL_DOUBLETAP = 0x14d, BTN_TOOL_TRIPLETAP = 0x14e
const BTN_TOOL_QUADTAP = 0x14f
export const TOOL_FINGERS = new Map([
  [BTN_TOOL_FINGER, 1],
  [BTN_TOOL_DOUBLETAP, 2],
  [BTN_TOOL_TRIPLETAP, 3],
  [BTN_TOOL_QUADTAP, 4],
])
const BTN_STYLUS = 0x14b, BTN_STYLUS2 = 0x14c
export const PEN_BUTTONS = new Map([[BTN_STYLUS, 3], [BTN_STYLUS2, 2]])
// X scroll convention: positive is down/right (buttons 5/7), negative up/left (buttons 4/6).
const WHEEL_BUTTONS = new Map([[REL_WHEEL, { positive: 5, negative: 4 }], [REL_HWHEEL, { positive: 7, negative: 6 }]])
export const EMPTY_ABS = Object.freeze({ x: null, y: null, xCode: null, yCode: null, mt: false, tracking: false })
export const scale_float = (value, minimum, maximum, extent) => {
  if (maximum <= minimum || extent <= 1) return 0
  return ((value - minimum) * (extent - 1)) / (maximum - minimum)
}
export const scale = (value, minimum, maximum, extent) => Math.round(scale_float(value, minimum, maximum, extent))
// X LEDs: CapsLock is bit 0 and NumLock bit 1; evdev swaps those two bits.
const swap_lock_bits = (mask) => (mask & ~0x03) | ((mask & 0x01) << 1) | ((mask & 0x02) >> 1)
export const leds_from_evdev = (mask) => swap_lock_bits(mask), leds_to_evdev = (mask) => swap_lock_bits(mask)
export const x_keycode = (code) => (code <= KEYCODE_LIMIT ? evdev_to_xkeycode(code) : null)
export const create_device = (fields = {}) => {
  const abs = fields.abs ?? EMPTY_ABS
  const caps = { ...EMPTY_CAPS, ...(fields.caps ?? {}) }, props = fields.props ?? null
  const flags = device_flags(props, abs, caps), direct = fields.direct ?? flags.direct
  const buttonpad = fields.buttonpad ?? flags.buttonpad, leds = fields.leds ?? 0
  return {
    fd: fields.fd ?? -1,
    path: fields.path ?? '',
    name: fields.name ?? '',
    phys: fields.phys ?? '',
    props,
    abs,
    caps,
    keys: fields.keys ?? new Set(),
    keyCodes: fields.keyCodes ?? caps.keyCodes ?? [],
    rep: fields.rep ?? null,
    direct,
    buttonpad,
    pen: caps.pen === true,
    width: fields.width ?? 1280,
    height: fields.height ?? 800,
    useAbs: abs.x !== null && abs.y !== null && (direct || caps.relative !== true),
    dx: 0,
    dy: 0,
    absX: abs.x?.value ?? 0,
    absY: abs.y?.value ?? 0,
    moved: false,
    lastX: null,
    lastY: null,
    slot: 0,
    mtSlot: null,
    dropped: false,
    applied: false,
    leds,
    lastLeds: leds,
    wheelV: 0,
    wheelH: 0,
    active: new Set(),
    slots: [],
    tap: null,
    touching: false,
    tools: new Set(),
    toolFingers: 0,
    gesture: create_gesture(),
    clickButton: null,
    penMode: null,
    penButtons: new Set(),
    vtKey: 0,
  }
}
export const detent_events = (code, value, time) => {
  if (value === 0) return []
  const wheel = WHEEL_BUTTONS.get(code), count = Math.min(Math.abs(value), WHEEL_LIMIT)
  const number = value > 0 ? wheel.positive : wheel.negative
  const pair = [{ type: 'button', button: number, pressed: true, time }, {
    type: 'button',
    button: number,
    pressed: false,
    time,
  }]
  return Array.from({ length: count }, () => pair).flat()
}
export const scroll_event = (horizontal, vertical, time) =>
  horizontal === 0 && vertical === 0 ? [] : [{ type: 'scroll', horizontal, vertical, time }]
export const hi_res_detents = (device, axis, value) => {
  const field = axis === 'vertical' ? 'wheelV' : 'wheelH'
  const total = device[field] + value, detents = Math.trunc(total / HI_RES_PER_DETENT)
  device[field] = total - detents * HI_RES_PER_DETENT
  return detents
}
const pinch_events = (detents, time) => {
  if (detents === 0) return []
  return [{ type: 'key', keycode: CONTROL_KEYCODE, pressed: true, time }, ...detent_events(REL_WHEEL, -detents, time), {
    type: 'key',
    keycode: CONTROL_KEYCODE,
    pressed: false,
    time,
  }]
}
// touchpad.js horizontal fraction has the opposite sign to detents; flip to X (right positive).
const update_events = (update, time) => {
  if (update.type === 'pinch') return pinch_events(update.detents, time)
  const scrollX = -(update.scrollX ?? 0)
  return [
    ...scroll_event(scrollX, update.scrollY ?? 0, time),
    ...detent_events(REL_HWHEEL, update.horizontal, time),
    ...detent_events(REL_WHEEL, update.vertical, time),
  ]
}
export const gesture_events = (device, time) => track_gesture(device).flatMap((update) => update_events(update, time))
