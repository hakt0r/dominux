import { assert, test } from 'test:runner'
import {
  create_device,
  device_flags,
  gesture_events,
  is_companion_mouse,
  leds_from_evdev,
  leds_to_evdev,
  motion_event,
  scale,
  scale_float,
  TOUCHPAD_SENSITIVITY,
  translate,
  without_companion_mice,
} from '../src/backend/evdev_events.js'
import { clickpad_button, contact_count, finger_count } from '../src/backend/touchpad.js'

export const EV_KEY = 1
export const EV_REL = 2
export const EV_ABS = 3
export const REL_X = 0
export const REL_Y = 1
export const REL_HWHEEL = 6
export const REL_WHEEL = 8
export const ABS_X = 0
export const ABS_Y = 1
export const ABS_MT_SLOT = 0x2f
export const ABS_MT_POSITION_X = 0x35
export const ABS_MT_POSITION_Y = 0x36
export const ABS_MT_TRACKING_ID = 0x39
export const BTN_LEFT = 0x110
export const BTN_TOOL_PEN = 0x140
export const BTN_TOOL_RUBBER = 0x141
export const BTN_TOOL_FINGER = 0x145
export const BTN_TOUCH = 0x14a
export const BTN_STYLUS = 0x14b
export const BTN_STYLUS2 = 0x14c

export const info = (minimum, maximum, value = minimum) => ({ minimum, maximum, value })
export const axes = (x, y, extra = {}) => ({ x, y, xCode: ABS_X, yCode: ABS_Y, mt: false, ...extra })
export const event = (type, code, value) => ({ type, code, value, sec: 0, usec: 0 })

export const touchpad = (overrides = {}) =>
  create_device({
    width: 1280,
    height: 800,
    abs: axes(info(0, 3000, 1500), info(0, 2000, 1000)),
    caps: { pointer: true, buttons: 1, left: true },
    ...overrides,
  })

export const multitouch = (overrides = {}) =>
  create_device({
    width: 1280,
    height: 800,
    abs: axes(info(0, 4095, 0), info(0, 4095, 0), { xCode: ABS_MT_POSITION_X, yCode: ABS_MT_POSITION_Y, mt: true }),
    caps: { pointer: true, touch: true },
    ...overrides,
  })

export const report = (device, type, code, value) => translate(device, event(type, code, value))
export const abs_report = (device, code, value) => report(device, EV_ABS, code, value)
export const touch_delta = (from, to, maximum, extent) =>
  Math.round((scale_float(to, 0, maximum, extent) - scale_float(from, 0, maximum, extent)) * TOUCHPAD_SENSITIVITY)
export const device_slot = (device, slot) => {
  abs_report(device, ABS_MT_SLOT, slot)
  return device
}

export const tap_pad = () => multitouch({ caps: { pointer: true } })
export const at = (type, code, value, ms) => ({
  type,
  code,
  value,
  sec: Math.floor(ms / 1000),
  usec: (ms % 1000) * 1000,
})
export const feed = (device, events) => events.flatMap((item) => translate(device, item))
export const contact = (device, slot, id, x, y, ms) =>
  feed(device, [
    at(EV_ABS, ABS_MT_SLOT, slot, ms),
    at(EV_ABS, ABS_MT_TRACKING_ID, id, ms),
    at(EV_ABS, ABS_MT_POSITION_X, x, ms),
    at(EV_ABS, ABS_MT_POSITION_Y, y, ms),
  ])
export const liftoff = (device, slot, ms) =>
  feed(device, [
    at(EV_ABS, ABS_MT_SLOT, slot, ms),
    at(EV_ABS, ABS_MT_TRACKING_ID, -1, ms),
  ])

export const buttonpad = (overrides = {}) =>
  multitouch({
    caps: { pointer: true, left: true },
    buttonpad: true,
    ...overrides,
  })
export const pen = (overrides = {}) =>
  create_device({
    width: 1280,
    height: 800,
    abs: axes(info(0, 3000, 1500), info(0, 2000, 1000)),
    caps: { pointer: true, touch: true, pen: true },
    direct: true,
    ...overrides,
  })
export const move = (device, points, ms) =>
  feed(
    device,
    points.flatMap(([slot, x, y]) => [
      at(EV_ABS, ABS_MT_SLOT, slot, ms),
      at(EV_ABS, ABS_MT_POSITION_X, x, ms),
      at(EV_ABS, ABS_MT_POSITION_Y, y, ms),
    ]),
  )
export const pressed_buttons = (events) =>
  events.filter((item) => item.type === 'button' && item.pressed).map((item) => item.button)

export const EV_SYN = 0
export const syn = (ms) => at(EV_SYN, 0, 0, ms)
export const down = (slot, id, x, y, ms) => [
  at(EV_ABS, ABS_MT_SLOT, slot, ms),
  at(EV_ABS, ABS_MT_TRACKING_ID, id, ms),
  at(EV_ABS, ABS_MT_POSITION_X, x, ms),
  at(EV_ABS, ABS_MT_POSITION_Y, y, ms),
  syn(ms),
]
export const finger = (slot, x, y, ms) => [
  at(EV_ABS, ABS_MT_SLOT, slot, ms),
  at(EV_ABS, ABS_MT_POSITION_X, x, ms),
  at(EV_ABS, ABS_MT_POSITION_Y, y, ms),
]
export const liftoff_frame = (slot, ms) => [
  at(EV_ABS, ABS_MT_SLOT, slot, ms),
  at(EV_ABS, ABS_MT_TRACKING_ID, -1, ms),
  syn(ms),
]
export const wheel_buttons = (events) => [...new Set(pressed_buttons(events))]
export const real_pad = () =>
  create_device({
    width: 2880,
    height: 1800,
    phys: 'i2c-FTCS0038:00',
    props: new Uint8Array([5]),
    abs: axes(info(0, 1481, 694), info(0, 911, 467), {
      xCode: ABS_MT_POSITION_X,
      yCode: ABS_MT_POSITION_Y,
      mt: true,
      tracking: true,
    }),
    caps: { pointer: true, touch: true, left: true, relative: false },
  })
export const session = (device) => {
  const pointer = { x: 0, y: 0 }
  const step = (events, ms) => {
    for (const item of events) translate(device, item)
    const moved = motion_event(device, pointer, ms)
    if (moved !== null) {
      pointer.x = moved.x
      pointer.y = moved.y
    }
    return { moved, gestures: gesture_events(device, ms) }
  }
  return { pointer, step }
}

export const BTN_TOOL_DOUBLETAP = 0x14d
export const BTN_TOOL_TRIPLETAP = 0x14e
