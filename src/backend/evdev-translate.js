import { BTN_LEFT, BTN_TOOL_PEN, BTN_TOOL_RUBBER, BTN_TOUCH, BUTTONS } from './evdev_caps.js'
import {
  clickpad_button,
  finger_count,
  gesture_reset,
  tap_begin,
  tap_cancel,
  tap_fingers,
  tap_move,
  tap_release,
} from './touchpad.js'
import {
  ABS_MT_POSITION_X,
  ABS_MT_POSITION_Y,
  ABS_MT_SLOT,
  ABS_MT_TRACKING_ID,
  detent_events,
  EV_ABS,
  EV_KEY,
  EV_REL,
  hi_res_detents,
  HI_RES_PER_DETENT,
  PEN_BUTTONS,
  REL_HWHEEL,
  REL_HWHEEL_HI_RES,
  REL_WHEEL,
  REL_WHEEL_HI_RES,
  REL_X,
  REL_Y,
  scale,
  scale_float,
  scroll_event,
  TOOL_FINGERS,
  x_keycode,
} from './evdev-device.js'
import { live_count, SCROLL_FINGERS, TOUCHPAD_SENSITIVITY } from './touchpad.js'
const clamp = (value, low, high) => Math.max(low, Math.min(high, value))
const tracks_touch = (device) => device.caps.touch || device.abs.mt || device.abs.tracking === true
const touch_active = (device) => device.touching || device.active.size > 0
const in_range = (axis, value) => value >= axis.minimum && value <= axis.maximum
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
  const button = PEN_BUTTONS.get(event.code), pressed = event.value !== 0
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
  return button == null ? [] : [{ type: 'button', button, pressed, time }]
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
  if (entry != null) entry.id = null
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
const prune_contacts = (device) => {
  if (device.toolFingers <= 0 || device.active.size <= device.toolFingers) return
  const slots = [...device.active].sort((left, right) =>
    (device.slots[left]?.last ?? 0) - (device.slots[right]?.last ?? 0)
  )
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
    if (entry != null && entry.id === id) return slot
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
  if (device.direct) {
    return primary && device.caps.touch !== true ? [{ type: 'button', button: 1, pressed: false, time }] : []
  }
  return tap_release(device, time)
}
const touch_tracking = (
  device,
  event,
  time,
) => (event.value >= 0 ? touch_down(device, event.value, time) : touch_up(device, time))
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
  const mt = device.abs.mt === true, mtX = mt && event.code === ABS_MT_POSITION_X
  const mtY = mt && event.code === ABS_MT_POSITION_Y, xAxis = mtX || event.code === device.abs.xCode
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
// Kernel BTN_TOOL bits name real fingers; prune phantom slots after a missed tracking-id lift.
export const sync_events = (device, previous, current, time, previous_active = false) => {
  const events = []
  if (device.pen === true) {
    for (const code of previous) if (PEN_BUTTONS.has(code)) device.penButtons.add(PEN_BUTTONS.get(code))
  }
  for (const code of [...previous].sort((left, right) => left - right)) {
    if (!current.has(code)) events.push(...release_code(device, code, time))
  }
  for (const code of [...current].sort((left, right) => left - right)) {
    if (!previous.has(code)) events.push(...press_code(device, code, time))
  }
  if (previous_active && !current.has(BTN_TOUCH) && !previous.has(BTN_TOUCH) && device.direct === true) {
    events.push(...touch_button(device, false, time))
  }
  return events
}
export const release_events = (device, time) => {
  const codes = new Set([...device.keys, ...device.tools])
  const events = []
  for (const code of [...codes].sort((left, right) => left - right)) {
    events.push(...release_code(device, code, time))
  }
  if ((device.touching || device.active.size > 0) && device.direct === true && !device.keys.has(BTN_TOUCH)) {
    events.push(...touch_button(device, false, time))
  }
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
  const px = clamp(pointer.x + dx, 0, device.width - 1), py = clamp(pointer.y + dy, 0, device.height - 1)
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
  const dx = device.dx, dy = device.dy, x = clamp(pointer.x + dx, 0, device.width - 1)
  const y = clamp(pointer.y + dy, 0, device.height - 1)
  device.dx = 0
  device.dy = 0
  return { type: 'motion', x, y, dx, dy, time }
}
