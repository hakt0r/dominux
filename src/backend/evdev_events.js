// evdev_events — pure evdev translation: key/button mapping, wheel detents,
// touch and MT state, and absolute/relative pointer math. The I/O side lives in
// evdev.js, classification in evdev_caps.js and gestures in touchpad.js.

import { evdev_to_xkeycode, KEYCODE_MAX } from 'rt:x11/server/keymap.js'
import {
  BTN_LEFT,
  BTN_TOOL_PEN,
  BTN_TOOL_RUBBER,
  BTN_TOUCH,
  BUTTONS,
  EMPTY_CAPS,
  device_flags,
} from './evdev_caps.js'
import {
  CONTROL_KEYCODE,
  SCROLL_FINGERS,
  TOUCHPAD_SENSITIVITY,
  clickpad_button,
  contact_count,
  finger_count,
  live_count,
  create_gesture,
  gesture_reset,
  tap_begin,
  tap_cancel,
  tap_fingers,
  tap_move,
  tap_release,
  track_gesture,
} from './touchpad.js'

export { TOUCHPAD_SENSITIVITY, contact_count, finger_count, live_count } from './touchpad.js'
export {
  capabilities, device_flags, has_bit, is_companion_mouse, is_direct, without_companion_mice,
} from './evdev_caps.js'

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
export const REL_WHEEL_HI_RES = 11
export const REL_HWHEEL_HI_RES = 12
export const ABS_X = 0
export const ABS_Y = 1
export const ABS_MT_POSITION_X = 0x35
export const ABS_MT_POSITION_Y = 0x36
const ABS_MT_SLOT = 0x2f
export const ABS_MT_TRACKING_ID = 0x39

const KEYCODE_LIMIT = KEYCODE_MAX - 8
export const HI_RES_PER_DETENT = 120
const WHEEL_LIMIT = 32

const BTN_TOOL_FINGER = 0x145
const BTN_TOOL_DOUBLETAP = 0x14d
const BTN_TOOL_TRIPLETAP = 0x14e
const BTN_TOOL_QUADTAP = 0x14f
const TOOL_FINGERS = new Map([
  [BTN_TOOL_FINGER, 1], [BTN_TOOL_DOUBLETAP, 2], [BTN_TOOL_TRIPLETAP, 3], [BTN_TOOL_QUADTAP, 4],
])
const BTN_STYLUS = 0x14b
const BTN_STYLUS2 = 0x14c

const PEN_BUTTONS = new Map([[BTN_STYLUS, 3], [BTN_STYLUS2, 2]])
// X convention (libinput/Xorg): positive scroll is down or right, which is
// button 5 and button 7; negative is up or left (buttons 4 and 6).
const WHEEL_BUTTONS = new Map([
  [REL_WHEEL, { positive: 5, negative: 4 }],
  [REL_HWHEEL, { positive: 7, negative: 6 }],
])

export const EMPTY_ABS = Object.freeze({ x: null, y: null, xCode: null, yCode: null, mt: false, tracking: false })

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
  const props = fields.props ?? null
  const flags = device_flags(props, abs, caps)
  const direct = fields.direct ?? flags.direct
  const buttonpad = fields.buttonpad ?? flags.buttonpad
  const leds = fields.leds ?? 0
  return {
    fd: fields.fd ?? -1, path: fields.path ?? '', name: fields.name ?? '', phys: fields.phys ?? '',
    props, abs, caps, keys: fields.keys ?? new Set(), keyCodes: fields.keyCodes ?? caps.keyCodes ?? [],
    rep: fields.rep ?? null, direct, buttonpad, pen: caps.pen === true,
    width: fields.width ?? 1280, height: fields.height ?? 800,
    useAbs: abs.x !== null && abs.y !== null && (direct || caps.relative !== true),
    dx: 0, dy: 0, absX: abs.x?.value ?? 0, absY: abs.y?.value ?? 0,
    moved: false, lastX: null, lastY: null, slot: 0, mtSlot: null,
    dropped: false, applied: false, leds, lastLeds: leds, wheelV: 0, wheelH: 0,
    active: new Set(), slots: [], tap: null, touching: false, tools: new Set(), toolFingers: 0,
    gesture: create_gesture(), clickButton: null, penMode: null, penButtons: new Set(), vtKey: 0,
  }
}

const tracks_touch = (device) => device.caps.touch || device.abs.mt || device.abs.tracking === true
const touch_active = (device) => device.touching || device.active.size > 0
const in_range = (axis, value) => value >= axis.minimum && value <= axis.maximum

const detent_events = (code, value, time) => {
  if (value === 0) return []
  const wheel = WHEEL_BUTTONS.get(code)
  const count = Math.min(Math.abs(value), WHEEL_LIMIT)
  const number = value > 0 ? wheel.positive : wheel.negative
  const pair = [
    { type: 'button', button: number, pressed: true, time },
    { type: 'button', button: number, pressed: false, time },
  ]
  return Array.from({ length: count }, () => pair).flat()
}

const scroll_event = (horizontal, vertical, time) =>
  horizontal === 0 && vertical === 0 ? [] : [{ type: 'scroll', horizontal, vertical, time }]

const hi_res_detents = (device, axis, value) => {
  const field = axis === 'vertical' ? 'wheelV' : 'wheelH'
  const total = device[field] + value
  const detents = Math.trunc(total / HI_RES_PER_DETENT)
  device[field] = total - detents * HI_RES_PER_DETENT
  return detents
}

const pinch_events = (detents, time) => {
  if (detents === 0) return []
  return [
    { type: 'key', keycode: CONTROL_KEYCODE, pressed: true, time },
    ...detent_events(REL_WHEEL, -detents, time),
    { type: 'key', keycode: CONTROL_KEYCODE, pressed: false, time },
  ]
}

const update_events = (update, time) => {
  if (update.type === 'pinch') return pinch_events(update.detents, time)
  // touchpad.js gives its horizontal valuator fraction the opposite sign to
  // its detent; flip it to the X convention (positive scroll is right).
  const scrollX = -(update.scrollX ?? 0)
  return [
    ...scroll_event(scrollX, update.scrollY ?? 0, time),
    ...detent_events(REL_HWHEEL, update.horizontal, time),
    ...detent_events(REL_WHEEL, update.vertical, time),
  ]
}

export const gesture_events = (device, time) =>
  track_gesture(device).flatMap((update) => update_events(update, time))

const forget_anchor = (device) => {
  device.lastX = null
  device.lastY = null
}

const pen_tip_button = (device) => (device.pen === true && device.penMode === 'rubber' ? 3 : 1)

const remember_pen_button = (device, button, pressed) => {
  if (device.pen !== true) return
  if (pressed) device.penButtons.add(button)
  else device.penButtons.delete(button)
}

const touch_button = (device, pressed, time) => {
  forget_anchor(device)
  device.moved = false
  device.touching = pressed
  if (!pressed) clear_contacts(device)
  if (!device.direct) return []
  const button = pen_tip_button(device)
  remember_pen_button(device, button, pressed)
  return [{ type: 'button', button, pressed, time }]
}

const pen_proximity = (device, event, time) => {
  const mode = event.code === BTN_TOOL_RUBBER ? 'rubber' : 'pen'
  if (event.value !== 0) {
    device.penMode = mode
    return []
  }
  if (device.penMode !== mode) return []
  device.penMode = null
  const released = [...device.penButtons].map((button) => ({ type: 'button', button, pressed: false, time }))
  device.penButtons.clear()
  return released
}

const pen_button = (device, event, time) => {
  if (device.penMode === null) return []
  const button = PEN_BUTTONS.get(event.code)
  const pressed = event.value !== 0
  if (pressed) tap_cancel(device)
  remember_pen_button(device, button, pressed)
  return [{ type: 'button', button, pressed, time }]
}

const buttonpad_button = (device, code, pressed) => {
  if (code !== BTN_LEFT) return BUTTONS.get(code)
  const fingers = finger_count(device)
  if (pressed) {
    device.clickButton = clickpad_button(fingers)
    return device.clickButton
  }
  const button = device.clickButton ?? clickpad_button(fingers)
  device.clickButton = null
  return button
}

const pointer_button = (device, event, time) => {
  const pressed = event.value !== 0
  if (pressed) tap_cancel(device)
  const button = device.buttonpad === true ? buttonpad_button(device, event.code, pressed) : BUTTONS.get(event.code)
  return button === undefined || button === null ? [] : [{ type: 'button', button, pressed, time }]
}

const ensure_slot = (device, slot) => {
  while (device.slots.length <= slot) device.slots.push(null)
  if (device.slots[slot] === null || device.slots[slot] === undefined) {
    device.slots[slot] = { id: null, x: null, y: null, px: null, py: null, last: 0 }
  }
  return device.slots[slot]
}

const record_axis = (device, slot, xAxis, value, time) => {
  const axis = xAxis ? device.abs.x : device.abs.y
  if (axis === null) return
  const entry = ensure_slot(device, slot)
  entry.last = time
  const extent = xAxis ? device.width : device.height
  if (xAxis) {
    entry.x = value
    entry.px = scale_float(value, axis.minimum, axis.maximum, extent)
  } else {
    entry.y = value
    entry.py = scale_float(value, axis.minimum, axis.maximum, extent)
  }
}

const lowest_active = (device) => {
  for (let slot = 0; slot < device.slots.length; slot++) if (device.active.has(slot)) return slot
  return null
}

const drop_slot = (device, slot) => {
  device.active.delete(slot)
  const entry = device.slots[slot]
  if (entry !== null && entry !== undefined) entry.id = null
}

const tool_count = (device) => {
  let count = 0
  for (const code of device.tools) count = Math.max(count, TOOL_FINGERS.get(code) ?? 0)
  return count
}

const clear_contacts = (device) => {
  for (const slot of [...device.active]) drop_slot(device, slot)
  device.mtSlot = null
  device.moved = false
  forget_anchor(device)
  gesture_reset(device)
}

// The kernel's BTN_TOOL bits name the real number of fingers. A missed
// tracking-id lift leaves a phantom slot behind, so prune the oldest contacts
// until the slot count matches what the kernel says is down.
const prune_contacts = (device) => {
  if (device.toolFingers <= 0 || device.active.size <= device.toolFingers) return
  const slots = [...device.active].sort((left, right) =>
    (device.slots[left]?.last ?? 0) - (device.slots[right]?.last ?? 0))
  for (const slot of slots.slice(0, device.active.size - device.toolFingers)) drop_slot(device, slot)
  if (device.mtSlot !== null && !device.active.has(device.mtSlot)) device.mtSlot = lowest_active(device)
  gesture_reset(device)
}

const update_tools = (device, code, pressed) => {
  if (pressed) device.tools.add(code)
  else device.tools.delete(code)
  device.toolFingers = tool_count(device)
  prune_contacts(device)
  gesture_reset(device)
}

const slot_of_id = (device, id) => {
  for (let slot = 0; slot < device.slots.length; slot++) {
    const entry = device.slots[slot]
    if (entry !== null && entry !== undefined && entry.id === id) return slot
  }
  return null
}

const touch_down = (device, id, time) => {
  const slot = device.slot
  const stale = slot_of_id(device, id)
  if (stale !== null && stale !== slot) drop_slot(device, stale)
  const entry = ensure_slot(device, slot)
  entry.id = id
  entry.last = time
  device.active.add(slot)
  forget_anchor(device)
  device.moved = false
  gesture_reset(device)
  if (device.direct !== true) {
    tap_begin(device, time)
    tap_fingers(device)
  }
  if (device.mtSlot === null || device.mtSlot === stale) device.mtSlot = slot
  if (slot !== device.mtSlot) return []
  return device.direct && device.caps.touch !== true ? [{ type: 'button', button: 1, pressed: true, time }] : []
}

const touch_up = (device, time) => {
  const slot = device.slot
  const primary = slot === device.mtSlot
  drop_slot(device, slot)
  forget_anchor(device)
  device.moved = false
  gesture_reset(device)
  if (primary) device.mtSlot = lowest_active(device)
  if (device.active.size > 0) return []
  if (device.direct) return primary && device.caps.touch !== true ? [{ type: 'button', button: 1, pressed: false, time }] : []
  return tap_release(device, time)
}

const touch_tracking = (device, event, time) =>
  (event.value >= 0 ? touch_down(device, event.value, time) : touch_up(device, time))

// Kernel REL_WHEEL is positive for wheel up; X scroll deltas are positive for
// down (and negative for up), so the vertical sign flips here.
const translate_rel = (device, event, time) => {
  if (event.code === REL_WHEEL_HI_RES) {
    const delta = -event.value
    const detents = hi_res_detents(device, 'vertical', delta)
    return [...scroll_event(0, delta, time), ...detent_events(REL_WHEEL, detents, time)]
  }
  if (event.code === REL_HWHEEL_HI_RES) {
    const detents = hi_res_detents(device, 'horizontal', event.value)
    return [...scroll_event(event.value, 0, time), ...detent_events(REL_HWHEEL, detents, time)]
  }
  if (event.code === REL_WHEEL) {
    if (device.caps.wheelHiRes === true) return []
    const delta = -event.value
    const scroll = device.caps.wheel === true ? scroll_event(0, delta * HI_RES_PER_DETENT, time) : []
    return [...scroll, ...detent_events(REL_WHEEL, delta, time)]
  }
  if (event.code === REL_HWHEEL) {
    if (device.caps.hwheelHiRes === true) return []
    const scroll = device.caps.hwheel === true ? scroll_event(event.value * HI_RES_PER_DETENT, 0, time) : []
    return [...scroll, ...detent_events(REL_HWHEEL, event.value, time)]
  }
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
  const mt = device.abs.mt === true
  const mtX = mt && event.code === ABS_MT_POSITION_X
  const mtY = mt && event.code === ABS_MT_POSITION_Y
  const xAxis = mtX || event.code === device.abs.xCode
  const yAxis = mtY || event.code === device.abs.yCode
  if (!xAxis && !yAxis) return []
  if (tracks_touch(device) && device.pen !== true && !touch_active(device)) return []
  if (xAxis && (device.abs.x === null || !in_range(device.abs.x, event.value))) return []
  if (yAxis && (device.abs.y === null || !in_range(device.abs.y, event.value))) return []
  const slot = mtX || mtY ? device.slot : device.mtSlot
  if (slot !== null) record_axis(device, slot, xAxis, event.value, time)
  const primary = mtX || mtY ? device.slot === device.mtSlot : true
  if (!primary) return []
  if (xAxis) device.absX = event.value
  if (yAxis) device.absY = event.value
  device.moved = true
  if (device.tap !== null) tap_move(device, xAxis ? 'x' : 'y', event.value)
  return []
}

const translate_key = (device, event, time) => {
  if (event.code === BTN_TOUCH) return touch_button(device, event.value !== 0, time)
  if (TOOL_FINGERS.has(event.code)) {
    update_tools(device, event.code, event.value !== 0)
    device.touching = device.toolFingers > 0
    device.moved = false
    forget_anchor(device)
    return []
  }
  if (event.code === BTN_TOOL_PEN || event.code === BTN_TOOL_RUBBER) return pen_proximity(device, event, time)
  if (device.pen === true && PEN_BUTTONS.has(event.code)) return pen_button(device, event, time)
  if (BUTTONS.has(event.code)) return pointer_button(device, event, time)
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

const release_code = (device, code, time) => {
  if (code === BTN_TOUCH) return touch_button(device, false, time)
  if (TOOL_FINGERS.has(code)) return update_tools(device, code, false) ?? []
  if (code === BTN_TOOL_PEN || code === BTN_TOOL_RUBBER) return pen_proximity(device, { code, value: 0 }, time)
  if (device.pen === true && PEN_BUTTONS.has(code)) {
    const button = PEN_BUTTONS.get(code)
    if (!device.penButtons.delete(button)) return []
    return [{ type: 'button', button, pressed: false, time }]
  }
  if (BUTTONS.has(code)) return pointer_button(device, { code, value: 0 }, time)
  const keycode = x_keycode(code)
  return keycode === null ? [] : [{ type: 'key', keycode, pressed: false, time }]
}

const press_code = (device, code, time) => {
  if (code === BTN_TOUCH) return touch_button(device, true, time)
  if (TOOL_FINGERS.has(code)) return update_tools(device, code, true) ?? []
  if (code === BTN_TOOL_PEN || code === BTN_TOOL_RUBBER) return pen_proximity(device, { code, value: 1 }, time)
  if (device.pen === true && PEN_BUTTONS.has(code)) return pen_button(device, { code, value: 1 }, time)
  if (BUTTONS.has(code)) return pointer_button(device, { code, value: 1 }, time)
  const keycode = x_keycode(code)
  return keycode === null ? [] : [{ type: 'key', keycode, pressed: true, time }]
}

export const sync_events = (device, previous, current, time, previous_active = false) => {
  const events = []
  if (device.pen === true) {
    for (const code of previous) if (PEN_BUTTONS.has(code)) device.penButtons.add(PEN_BUTTONS.get(code))
  }
  for (const code of [...previous].sort((left, right) => left - right))
    if (!current.has(code)) events.push(...release_code(device, code, time))
  for (const code of [...current].sort((left, right) => left - right))
    if (!previous.has(code)) events.push(...press_code(device, code, time))
  if (previous_active && !current.has(BTN_TOUCH) && !previous.has(BTN_TOUCH) && device.direct === true)
    events.push(...touch_button(device, false, time))
  return events
}

export const release_events = (device, time) => {
  const codes = new Set([...device.keys, ...device.tools])
  const events = []
  for (const code of [...codes].sort((left, right) => left - right))
    events.push(...release_code(device, code, time))
  if ((device.touching || device.active.size > 0) && device.direct === true && !device.keys.has(BTN_TOUCH))
    events.push(...touch_button(device, false, time))
  device.dx = 0
  device.dy = 0
  device.moved = false
  clear_contacts(device)
  gesture_reset(device)
  device.tools.clear()
  device.toolFingers = 0
  device.penMode = null
  device.penButtons.clear()
  return events
}

const direct_motion = (device, pointer, time) => {
  const x = clamp(scale(device.absX, device.abs.x.minimum, device.abs.x.maximum, device.width), 0, device.width - 1)
  const y = clamp(scale(device.absY, device.abs.y.minimum, device.abs.y.maximum, device.height), 0, device.height - 1)
  return { type: 'motion', x, y, dx: x - pointer.x, dy: y - pointer.y, time }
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
  return { type: 'motion', x: px, y: py, dx, dy, time }
}

const absolute_motion = (device, pointer, time) => {
  device.moved = false
  if (!device.direct) return touchpad_motion(device, pointer, time)
  if (tracks_touch(device) && device.pen !== true && !touch_active(device)) return null
  return direct_motion(device, pointer, time)
}

export const motion_event = (device, pointer, time) => {
  if (device.direct !== true && live_count(device) >= SCROLL_FINGERS) {
    device.moved = false
    return null
  }
  if (device.useAbs && device.moved) return absolute_motion(device, pointer, time)
  if (device.dx === 0 && device.dy === 0) return null
  const dx = device.dx
  const dy = device.dy
  const x = clamp(pointer.x + dx, 0, device.width - 1)
  const y = clamp(pointer.y + dy, 0, device.height - 1)
  device.dx = 0
  device.dy = 0
  return { type: 'motion', x, y, dx, dy, time }
}
