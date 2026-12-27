// evdev — pure translation and absolute/relative pointer logic. The ioctl
// decoding is exercised on real hardware; these tests pin the arithmetic and
// the multi-touch/touchpad state machine.

import { test, assert } from 'test:runner'
import {
  create_device,
  gesture_events,
  is_companion_mouse,
  leds_from_evdev,
  leds_to_evdev,
  motion_event,
  scale,
  scale_float,
  translate,
  without_companion_mice,
  TOUCHPAD_SENSITIVITY,
  device_flags,
} from '../src/backend/evdev_events.js'
import { clickpad_button, contact_count, finger_count } from '../src/backend/touchpad.js'

const EV_KEY = 1
const EV_REL = 2
const EV_ABS = 3
const REL_X = 0
const REL_Y = 1
const REL_HWHEEL = 6
const REL_WHEEL = 8
const ABS_X = 0
const ABS_Y = 1
const ABS_MT_SLOT = 0x2f
const ABS_MT_POSITION_X = 0x35
const ABS_MT_POSITION_Y = 0x36
const ABS_MT_TRACKING_ID = 0x39
const BTN_LEFT = 0x110
const BTN_TOOL_PEN = 0x140
const BTN_TOOL_RUBBER = 0x141
const BTN_TOOL_FINGER = 0x145
const BTN_TOUCH = 0x14a
const BTN_STYLUS = 0x14b
const BTN_STYLUS2 = 0x14c

const info = (minimum, maximum, value = minimum) => ({ minimum, maximum, value })
const axes = (x, y, extra = {}) => ({ x, y, xCode: ABS_X, yCode: ABS_Y, mt: false, ...extra })
const event = (type, code, value) => ({ type, code, value, sec: 0, usec: 0 })

const touchpad = (overrides = {}) => create_device({
  width: 1280,
  height: 800,
  abs: axes(info(0, 3000, 1500), info(0, 2000, 1000)),
  caps: { pointer: true, buttons: 1, left: true },
  ...overrides,
})

const multitouch = (overrides = {}) => create_device({
  width: 1280,
  height: 800,
  abs: axes(info(0, 4095, 0), info(0, 4095, 0), { xCode: ABS_MT_POSITION_X, yCode: ABS_MT_POSITION_Y, mt: true }),
  caps: { pointer: true, touch: true },
  ...overrides,
})

const report = (device, type, code, value) => translate(device, event(type, code, value))
const abs_report = (device, code, value) => report(device, EV_ABS, code, value)
const touch_delta = (from, to, maximum, extent) =>
  Math.round((scale_float(to, 0, maximum, extent) - scale_float(from, 0, maximum, extent)) * TOUCHPAD_SENSITIVITY)
const device_slot = (device, slot) => {
  abs_report(device, ABS_MT_SLOT, slot)
  return device
}

await test('scale maps the absolute range onto the whole extent', () => {
  assert.equal(scale(0, 0, 100, 1280), 0, 'minimum lands on zero')
  assert.equal(scale(100, 0, 100, 1280), 1279, 'maximum lands on extent - 1')
  assert.equal(scale(50, 0, 100, 1280), 640, 'the midpoint rounds')
  assert.equal(scale(10, 10, 10, 1280), 0, 'a degenerate range has no motion')
  assert.equal(scale(5, 0, 10, 1), 0, 'a single-pixel extent has no motion')
})

await test('a touchpad seeds its position before emitting relative motion', () => {
  const device = touchpad()
  const pointer = { x: 640, y: 400 }
  abs_report(device, ABS_X, 1500)
  abs_report(device, ABS_Y, 1000)
  assert.equal(motion_event(device, pointer, 1), null, 'the first report only seeds lastX/lastY')
  abs_report(device, ABS_X, 1800)
  abs_report(device, ABS_Y, 1100)
  const moved = motion_event(device, pointer, 2)
  assert.equal(moved.x, 800, 'x delta is scaled and multiplied by the touchpad sensitivity')
  assert.equal(moved.y, 450, 'y delta follows the same rule')
  assert.equal(pointer.x, 640, 'the caller owns the pointer position')
})

await test('a resting touchscreen is silent and a live touch follows the panel', () => {
  const device = multitouch({ direct: true })
  abs_report(device, ABS_MT_POSITION_X, 0)
  abs_report(device, ABS_MT_POSITION_Y, 0)
  assert.equal(motion_event(device, { x: 640, y: 400 }, 4), null, 'an idle panel does not move the pointer')
  abs_report(device_slot(device, 0), ABS_MT_TRACKING_ID, 1)
  abs_report(device, ABS_MT_POSITION_X, 2048)
  abs_report(device, ABS_MT_POSITION_Y, 4095)
  const moved = motion_event(device, { x: 640, y: 400 }, 5)
  assert.equal(moved.x, 640, 'x is scaled from the MT range')
  assert.equal(moved.y, 799, 'y reaches the last screen row')
  abs_report(device, ABS_MT_POSITION_X, 9000)
  assert.equal(motion_event(device, { x: 640, y: 400 }, 6), null, 'an out-of-range axis is not a corner warp')
  abs_report(device, ABS_MT_POSITION_X, 0)
  assert.equal(motion_event(device, { x: 640, y: 400 }, 7).x, 0, 'a live touch can reach the left edge')
  abs_report(device_slot(device, 0), ABS_MT_TRACKING_ID, -1)
  abs_report(device, ABS_MT_POSITION_X, 2048)
  abs_report(device, ABS_MT_POSITION_Y, 2048)
  assert.equal(motion_event(device, { x: 0, y: 0 }, 8), null, 'the lift leaves the pointer where it was')
})

await test('a touchscreen that reports BTN_TOUCH moves only between press and release', () => {
  const device = multitouch({ direct: true, abs: axes(info(0, 4095, 0), info(0, 4095, 0)) })
  abs_report(device, ABS_X, 0)
  abs_report(device, ABS_Y, 0)
  assert.equal(motion_event(device, { x: 500, y: 500 }, 1), null, 'no contact, no motion')
  report(device, EV_KEY, BTN_TOUCH, 1)
  abs_report(device, ABS_X, 2048)
  abs_report(device, ABS_Y, 2048)
  const moved = motion_event(device, { x: 500, y: 500 }, 2)
  assert.equal(moved.x, 640)
  assert.equal(moved.y, 400)
  report(device, EV_KEY, BTN_TOUCH, 0)
  abs_report(device, ABS_X, 0)
  abs_report(device, ABS_Y, 0)
  assert.equal(motion_event(device, { x: 640, y: 400 }, 3), null, 'the release stays put')
})

await test('a direct device that prefers ABS_X still waits for its MT tracking id', () => {
  const device = create_device({
    width: 1280,
    height: 800,
    abs: axes(info(0, 4095, 0), info(0, 4095, 0), { tracking: true }),
    caps: { pointer: true },
    direct: true,
  })
  abs_report(device, ABS_X, 0)
  abs_report(device, ABS_Y, 0)
  assert.equal(motion_event(device, { x: 500, y: 500 }, 1), null, 'no contact, no motion')
  abs_report(device_slot(device, 0), ABS_MT_TRACKING_ID, 1)
  abs_report(device, ABS_X, 2048)
  abs_report(device, ABS_Y, 2048)
  const moved = motion_event(device, { x: 500, y: 500 }, 2)
  assert.equal(moved.x, 640)
  assert.equal(moved.y, 400)
  abs_report(device_slot(device, 0), ABS_MT_TRACKING_ID, -1)
  abs_report(device, ABS_X, 0)
  abs_report(device, ABS_Y, 0)
  assert.equal(motion_event(device, { x: 640, y: 400 }, 3), null, 'the release stays put')
})

await test('a resting absolute touchpad never jumps to the origin', () => {
  const device = multitouch({ caps: { pointer: true } })
  const pointer = { x: 640, y: 400 }
  abs_report(device_slot(device, 0), ABS_MT_TRACKING_ID, 1)
  abs_report(device, ABS_MT_POSITION_X, 3000)
  abs_report(device, ABS_MT_POSITION_Y, 2000)
  assert.equal(motion_event(device, pointer, 1), null, 'the contact seeds the anchor')
  abs_report(device_slot(device, 0), ABS_MT_TRACKING_ID, -1)
  abs_report(device, ABS_MT_POSITION_X, 0)
  abs_report(device, ABS_MT_POSITION_Y, 0)
  assert.equal(motion_event(device, pointer, 2), null, 'an idle report is not a jump to 0,0')
  abs_report(device, ABS_MT_POSITION_X, 0)
  abs_report(device, ABS_MT_POSITION_Y, 0)
  assert.equal(motion_event(device, pointer, 3), null, 'the pointer stays put')
  assert.equal(device.lastX, null, 'no anchor is seeded while untouched')
})

await test('a touchpad absolute delta only moves the pointer during a contact', () => {
  const device = multitouch({ caps: { pointer: true } })
  const pointer = { x: 640, y: 400 }
  abs_report(device, ABS_MT_POSITION_X, 100)
  abs_report(device, ABS_MT_POSITION_Y, 100)
  assert.equal(motion_event(device, pointer, 0), null, 'an idle report is ignored')
  abs_report(device_slot(device, 0), ABS_MT_TRACKING_ID, 1)
  abs_report(device, ABS_MT_POSITION_X, 100)
  abs_report(device, ABS_MT_POSITION_Y, 100)
  assert.equal(motion_event(device, pointer, 1), null, 'the contact seeds the anchor')
  abs_report(device, ABS_MT_POSITION_X, 200)
  const moved = motion_event(device, pointer, 2)
  assert.equal(moved.x, 640 + touch_delta(100, 200, 4095, 1280), 'the delta is relative')
})

await test('a device with both REL and ABS axes counts only REL', () => {
  const device = touchpad({ caps: { pointer: true, buttons: 1, left: true, relative: true } })
  assert.equal(device.useAbs, false, 'relative capability wins over absolute axes')
  report(device, EV_REL, REL_X, 5)
  report(device, EV_REL, REL_Y, -3)
  abs_report(device, ABS_X, 2900)
  abs_report(device, ABS_Y, 1900)
  const moved = motion_event(device, { x: 100, y: 100 }, 7)
  assert.equal(moved.x, 105, 'REL_X moves the pointer')
  assert.equal(moved.y, 97, 'REL_Y moves the pointer')
  assert.equal(motion_event(device, { x: 105, y: 97 }, 8), null, 'pending deltas are consumed once')
})

await test('a direct device takes its position from ABS while a relative one takes REL', () => {
  const screen = multitouch({ direct: true })
  assert.equal(screen.useAbs, true)
  report(screen, EV_REL, REL_X, 50)
  abs_report(device_slot(screen, 0), ABS_MT_TRACKING_ID, 1)
  abs_report(screen, ABS_MT_POSITION_X, 4095)
  abs_report(screen, ABS_MT_POSITION_Y, 0)
  const moved = motion_event(screen, { x: 10, y: 10 }, 9)
  assert.equal(moved.x, 1279, 'the touchscreen follows the absolute axis')
  assert.equal(moved.y, 0, 'REL is discarded on an absolute device')
})

await test('keyboard codes translate to X keycodes and stop at the X limit', () => {
  const keyboard = create_device({ caps: { keyboard: true } })
  assert.deepEqual(report(keyboard, EV_KEY, 30, 1), [{ type: 'key', keycode: 38, pressed: true, time: 0 }])
  assert.deepEqual(report(keyboard, EV_KEY, 30, 2), [], 'kernel autorepeat is left to the server repeat timer')
  assert.deepEqual(report(keyboard, EV_KEY, 247, 1), [{ type: 'key', keycode: 255, pressed: true, time: 0 }])
  assert.deepEqual(report(keyboard, EV_KEY, 248, 1), [], 'X keycodes end at 255, so evdev 248 has no mapping')
  assert.deepEqual(report(keyboard, EV_KEY, BTN_TOOL_FINGER, 1), [], 'BTN_TOOL_* is not a keyboard key')
})

await test('wheel values map to X buttons with a bounded repeat count', () => {
  const mouse = create_device({ caps: { pointer: true, buttons: 1, left: true } })
  const up = report(mouse, EV_REL, REL_WHEEL, 2)
  assert.equal(up.length, 4, 'one press/release pair per wheel detent')
  assert.deepEqual(up.map((item) => item.button), [4, 4, 4, 4], 'kernel wheel up is button 4')
  const down = report(mouse, EV_REL, REL_WHEEL, -1)
  assert.deepEqual(down.map((item) => item.button), [5, 5], 'kernel wheel down is button 5')
  const right = report(mouse, EV_REL, REL_HWHEEL, 1)
  assert.deepEqual(right.map((item) => item.button), [7, 7], 'REL_HWHEEL positive (scroll right) is button 7')
  const left = report(mouse, EV_REL, REL_HWHEEL, -1)
  assert.deepEqual(left.map((item) => item.button), [6, 6], 'REL_HWHEEL negative (scroll left) is button 6')
  assert.equal(report(mouse, EV_REL, REL_WHEEL, 1000).length, 64, 'a bogus value is capped at 32 detents')
})

await test('an absolute touchpad still scrolls through REL_WHEEL', () => {
  const device = touchpad()
  assert.equal(device.useAbs, true)
  const events = report(device, EV_REL, REL_WHEEL, 1)
  assert.deepEqual(events.map((item) => item.button), [4, 4], 'wheel buttons survive the absolute-axes path')
})

await test('BTN_TOUCH is a left click on a touchscreen but not on a touchpad', () => {
  const screen = multitouch({ direct: true })
  assert.deepEqual(report(screen, EV_KEY, BTN_TOUCH, 1), [{ type: 'button', button: 1, pressed: true, time: 0 }])
  assert.deepEqual(report(screen, EV_KEY, BTN_TOUCH, 0), [{ type: 'button', button: 1, pressed: false, time: 0 }])
  const pad = touchpad()
  assert.deepEqual(report(pad, EV_KEY, BTN_TOUCH, 1), [], 'finger presence must not click')
  assert.deepEqual(report(pad, EV_KEY, BTN_LEFT, 1), [{ type: 'button', button: 1, pressed: true, time: 0 }])
  abs_report(pad, ABS_X, 100)
  abs_report(pad, ABS_Y, 100)
  motion_event(pad, { x: 0, y: 0 }, 0)
  assert.deepEqual(report(pad, EV_KEY, BTN_TOOL_FINGER, 0), [], 'tool presence is filtered')
  assert.equal(pad.lastX, null, 'tool presence also forgets the anchor')
})

await test('a new touch does not jump the pointer on an absolute touchpad', () => {
  const device = touchpad()
  const pointer = { x: 640, y: 400 }
  report(device, EV_KEY, BTN_TOUCH, 1)
  abs_report(device, ABS_X, 100)
  abs_report(device, ABS_Y, 100)
  assert.equal(motion_event(device, pointer, 1), null, 'the touch seeds the anchor')
  abs_report(device, ABS_X, 200)
  const first = motion_event(device, pointer, 2)
  assert.equal(first.x, 640 + touch_delta(100, 200, 3000, 1280))
  report(device, EV_KEY, BTN_TOUCH, 0)
  assert.equal(device.lastX, null, 'lifting the finger forgets the anchor')
  report(device, EV_KEY, BTN_TOUCH, 1)
  abs_report(device, ABS_X, 2900)
  abs_report(device, ABS_Y, 1900)
  assert.equal(motion_event(device, pointer, 3), null, 'touching elsewhere seeds instead of jumping')
})

await test('MT-only devices follow the primary slot and use the MT range', () => {
  const screen = multitouch({ direct: true })
  abs_report(device_slot(screen, 0), ABS_MT_TRACKING_ID, 100)
  abs_report(screen, ABS_MT_POSITION_X, 2048)
  abs_report(screen, ABS_MT_POSITION_Y, 0)
  const first = motion_event(screen, { x: 0, y: 0 }, 10)
  assert.equal(first.x, 640, 'the primary contact maps through the MT absolute range')
  abs_report(device_slot(screen, 1), ABS_MT_TRACKING_ID, 200)
  abs_report(screen, ABS_MT_POSITION_X, 4095)
  abs_report(screen, ABS_MT_POSITION_Y, 4095)
  assert.equal(motion_event(screen, { x: 0, y: 0 }, 11), null, 'a second contact is ignored')
  abs_report(device_slot(screen, 0), ABS_MT_TRACKING_ID, -1)
  assert.deepEqual(report(screen, EV_KEY, BTN_TOUCH, 0), [{ type: 'button', button: 1, pressed: false, time: 0 }])
})

await test('MT tracking resets the relative anchor between contacts', () => {
  const pad = multitouch({ caps: { pointer: true } })
  abs_report(device_slot(pad, 0), ABS_MT_TRACKING_ID, 1)
  abs_report(pad, ABS_MT_POSITION_X, 100)
  abs_report(pad, ABS_MT_POSITION_Y, 100)
  assert.equal(motion_event(pad, { x: 500, y: 500 }, 1), null, 'the contact seeds the anchor')
  abs_report(pad, ABS_MT_POSITION_X, 200)
  const moved = motion_event(pad, { x: 500, y: 500 }, 2)
  assert.equal(moved.x, 500 + touch_delta(100, 200, 4095, 1280))
  abs_report(device_slot(pad, 0), ABS_MT_TRACKING_ID, -1)
  abs_report(device_slot(pad, 0), ABS_MT_TRACKING_ID, 2)
  abs_report(pad, ABS_MT_POSITION_X, 4000)
  abs_report(pad, ABS_MT_POSITION_Y, 4000)
  assert.equal(motion_event(pad, { x: 500, y: 500 }, 3), null, 'a new contact re-seeds the anchor')
})

await test('a report with no pending motion is silent', () => {
  assert.equal(motion_event(touchpad(), { x: 1, y: 1 }, 0), null)
  assert.equal(motion_event(create_device(), { x: 1, y: 1 }, 0), null)
})

await test('LED masks translate between evdev and X bit order', () => {
  assert.equal(leds_from_evdev(0x01), 0x02, 'evdev LED_NUML becomes X Num Lock')
  assert.equal(leds_from_evdev(0x02), 0x01, 'evdev LED_CAPSL becomes X Caps Lock')
  assert.equal(leds_from_evdev(0x04), 0x04, 'Scroll Lock keeps its bit')
  assert.equal(leds_to_evdev(0x02), 0x01, 'X Num Lock becomes evdev LED_NUML')
  assert.equal(leds_to_evdev(0x01), 0x02, 'X Caps Lock becomes evdev LED_CAPSL')
  assert.equal(leds_to_evdev(leds_from_evdev(0x07)), 0x07, 'the conversion is symmetric')
})

const tap_pad = () => multitouch({ caps: { pointer: true } })
const at = (type, code, value, ms) => ({ type, code, value, sec: Math.floor(ms / 1000), usec: (ms % 1000) * 1000 })
const feed = (device, events) => events.flatMap((item) => translate(device, item))
const contact = (device, slot, id, x, y, ms) => feed(device, [
  at(EV_ABS, ABS_MT_SLOT, slot, ms),
  at(EV_ABS, ABS_MT_TRACKING_ID, id, ms),
  at(EV_ABS, ABS_MT_POSITION_X, x, ms),
  at(EV_ABS, ABS_MT_POSITION_Y, y, ms),
])
const liftoff = (device, slot, ms) => feed(device, [
  at(EV_ABS, ABS_MT_SLOT, slot, ms),
  at(EV_ABS, ABS_MT_TRACKING_ID, -1, ms),
])

await test('a one-finger tap clicks button 1 on liftoff', () => {
  const device = tap_pad()
  contact(device, 0, 1, 2000, 2000, 0)
  assert.deepEqual(liftoff(device, 0, 120), [
    { type: 'button', button: 1, pressed: true, time: 120 },
    { type: 'button', button: 1, pressed: false, time: 120 },
  ])
})

await test('a moving finger is a drag, not a tap', () => {
  const device = tap_pad()
  contact(device, 0, 1, 1000, 1000, 0)
  contact(device, 0, 1, 1700, 1000, 40)
  assert.deepEqual(liftoff(device, 0, 120), [], 'travel beyond the slop suppresses the click')
})

await test('a slow press is not a tap', () => {
  const device = tap_pad()
  contact(device, 0, 1, 1000, 1000, 0)
  assert.deepEqual(liftoff(device, 0, 400), [], 'a held finger belongs to the drag path')
})

await test('a two-finger tap clicks button 3', () => {
  const device = tap_pad()
  contact(device, 0, 1, 1000, 1000, 0)
  contact(device, 1, 2, 3000, 3000, 10)
  assert.deepEqual(liftoff(device, 0, 130), [], 'the first finger lifting does not click')
  assert.deepEqual(liftoff(device, 1, 140), [
    { type: 'button', button: 3, pressed: true, time: 140 },
    { type: 'button', button: 3, pressed: false, time: 140 },
  ])
})

await test('a physical button during the gesture cancels the tap', () => {
  const device = tap_pad()
  contact(device, 0, 1, 1000, 1000, 0)
  report(device, EV_KEY, BTN_LEFT, 1)
  assert.deepEqual(liftoff(device, 0, 120), [], 'the physical click already reported the button')
})

await test('a direct touchscreen never synthesises a tap', () => {
  const screen = multitouch({ direct: true })
  contact(screen, 0, 1, 1000, 1000, 0)
  assert.deepEqual(liftoff(screen, 0, 120), [], 'touchscreens click through BTN_TOUCH instead')
})

const buttonpad = (overrides = {}) => multitouch({
  caps: { pointer: true, left: true },
  buttonpad: true,
  ...overrides,
})
const pen = (overrides = {}) => create_device({
  width: 1280,
  height: 800,
  abs: axes(info(0, 3000, 1500), info(0, 2000, 1000)),
  caps: { pointer: true, touch: true, pen: true },
  direct: true,
  ...overrides,
})
const move = (device, points, ms) => feed(device, points.flatMap(([slot, x, y]) => [
  at(EV_ABS, ABS_MT_SLOT, slot, ms),
  at(EV_ABS, ABS_MT_POSITION_X, x, ms),
  at(EV_ABS, ABS_MT_POSITION_Y, y, ms),
]))
const pressed_buttons = (events) => events.filter((item) => item.type === 'button' && item.pressed).map((item) => item.button)

await test('a clickpad maps 1/2/3-finger physical clicks to buttons 1/3/2', () => {
  assert.deepEqual([0, 1, 2, 3].map(clickpad_button), [1, 1, 3, 2], 'the finger-count table is explicit')
  const pad = buttonpad()
  contact(pad, 0, 1, 1000, 1000, 0)
  assert.deepEqual(pressed_buttons(report(pad, EV_KEY, BTN_LEFT, 1)), [1])
  assert.deepEqual(pressed_buttons(report(pad, EV_KEY, BTN_LEFT, 0)), [])
  contact(pad, 1, 2, 2000, 1000, 10)
  assert.deepEqual(pressed_buttons(report(pad, EV_KEY, BTN_LEFT, 1)), [3])
  contact(pad, 2, 3, 3000, 1000, 20)
  assert.deepEqual(pressed_buttons(report(pad, EV_KEY, BTN_LEFT, 0)), [])
  assert.deepEqual(pressed_buttons(report(pad, EV_KEY, BTN_LEFT, 1)), [2])
})

await test('a clickpad releases the button it pressed even after the finger count changes', () => {
  const pad = buttonpad()
  contact(pad, 0, 1, 1000, 1000, 0)
  contact(pad, 1, 2, 2000, 1000, 10)
  report(pad, EV_KEY, BTN_LEFT, 1)
  liftoff(pad, 1, 20)
  assert.deepEqual(report(pad, EV_KEY, BTN_LEFT, 0), [{ type: 'button', button: 3, pressed: false, time: 0 }])
})

await test('a clickpad press before any tracked finger falls back to button 1', () => {
  const pad = buttonpad()
  assert.deepEqual(pressed_buttons(report(pad, EV_KEY, BTN_LEFT, 1)), [1], 'no fingers are down yet')
  contact(pad, 0, 1, 1000, 1000, 10)
  contact(pad, 1, 2, 2000, 1000, 20)
  assert.deepEqual(report(pad, EV_KEY, BTN_LEFT, 0), [{ type: 'button', button: 1, pressed: false, time: 0 }])
})

await test('a non-buttonpad keeps a physical click on button 1', () => {
  const pad = multitouch({ caps: { pointer: true, left: true } })
  contact(pad, 0, 1, 1000, 1000, 0)
  contact(pad, 1, 2, 2000, 1000, 10)
  assert.deepEqual(pressed_buttons(report(pad, EV_KEY, BTN_LEFT, 1)), [1])
})

await test('a three-finger tap clicks the middle button', () => {
  const pad = buttonpad()
  contact(pad, 0, 1, 1000, 1000, 0)
  contact(pad, 1, 2, 1500, 1500, 10)
  contact(pad, 2, 3, 2000, 2000, 20)
  liftoff(pad, 0, 100)
  liftoff(pad, 1, 110)
  assert.deepEqual(pressed_buttons(liftoff(pad, 2, 120)), [2])
})

await test('a physical click cancels a multi-finger tap', () => {
  const pad = buttonpad()
  contact(pad, 0, 1, 1000, 1000, 0)
  contact(pad, 1, 2, 2000, 1000, 10)
  report(pad, EV_KEY, BTN_LEFT, 1)
  report(pad, EV_KEY, BTN_LEFT, 0)
  liftoff(pad, 0, 110)
  assert.deepEqual(liftoff(pad, 1, 120), [], 'the click already reported the button')
})

await test('two fingers scrolling emit wheel detents and suppress pointer motion', () => {
  const pad = buttonpad()
  const pointer = { x: 640, y: 400 }
  contact(pad, 0, 1, 1000, 1000, 0)
  contact(pad, 1, 2, 2000, 1000, 10)
  assert.deepEqual(gesture_events(pad, 10), [], 'the first report only seeds the centroid')
  move(pad, [[0, 1000, 1600], [1, 2000, 1600]], 20)
  assert.equal(motion_event(pad, pointer, 20), null, 'two fingers do not move the pointer')
  const events = gesture_events(pad, 20)
  assert.ok(events.length > 0, 'the scroll produces detents')
  assert.deepEqual([...new Set(pressed_buttons(events))], [5], 'X default scrolling moves the view down for fingers moving down')
})

await test('two fingers scrolling sideways emit horizontal wheel detents', () => {
  const pad = buttonpad()
  contact(pad, 0, 1, 1000, 1000, 0)
  contact(pad, 1, 2, 1000, 2000, 10)
  gesture_events(pad, 10)
  move(pad, [[0, 1600, 1000], [1, 1600, 2000]], 20)
  const events = gesture_events(pad, 20)
  assert.deepEqual([...new Set(pressed_buttons(events))], [7], 'X default scrolling moves the view right for fingers moving right')
  const scroll = events.find((item) => item.type === 'scroll')
  assert.ok(scroll !== undefined && scroll.horizontal > 0, 'positive horizontal valuator is right in the X convention')
})

await test('one-finger motion works again after a scroll gesture', () => {
  const pad = buttonpad()
  const pointer = { x: 640, y: 400 }
  contact(pad, 0, 1, 1000, 1000, 0)
  contact(pad, 1, 2, 2000, 1000, 10)
  gesture_events(pad, 10)
  move(pad, [[0, 1000, 1600], [1, 2000, 1600]], 20)
  gesture_events(pad, 20)
  liftoff(pad, 1, 30)
  move(pad, [[0, 1000, 2000]], 40)
  assert.equal(motion_event(pad, pointer, 40), null, 'the new single-finger anchor seeds first')
  move(pad, [[0, 1000, 2200]], 50)
  const moved = motion_event(pad, pointer, 50)
  assert.ok(moved !== null && moved.y > pointer.y, 'the remaining finger drives the pointer again')
})

await test('a pinch emits Ctrl plus a wheel detent and releases Ctrl', () => {
  const pad = buttonpad()
  contact(pad, 0, 1, 1000, 1000, 0)
  contact(pad, 1, 2, 3000, 1000, 10)
  gesture_events(pad, 10)
  move(pad, [[0, 500, 1000], [1, 3500, 1000]], 20)
  const events = gesture_events(pad, 20)
  const keys = events.filter((item) => item.type === 'key')
  assert.deepEqual(keys.map((item) => [item.keycode, item.pressed]), [[37, true], [37, false]], 'Ctrl brackets the detents')
  assert.deepEqual([...new Set(pressed_buttons(events))], [4], 'spreading fingers zooms in')
  assert.ok(pressed_buttons(events).length > 0)
})

await test('a three-finger swipe uses the larger horizontal threshold', () => {
  const pad = buttonpad()
  contact(pad, 0, 1, 1000, 1000, 0)
  contact(pad, 1, 2, 1500, 1000, 10)
  contact(pad, 2, 3, 2000, 1000, 20)
  gesture_events(pad, 20)
  move(pad, [[0, 2500, 1000], [1, 3000, 1000], [2, 3500, 1000]], 30)
  assert.deepEqual([...new Set(pressed_buttons(gesture_events(pad, 30)))], [7])
})

await test('a three-finger swipe downward emits wheel-down detents', () => {
  const pad = buttonpad()
  contact(pad, 0, 1, 1000, 500, 0)
  contact(pad, 1, 2, 1000, 1000, 10)
  contact(pad, 2, 3, 1000, 1500, 20)
  gesture_events(pad, 20)
  move(pad, [[0, 1000, 2000], [1, 1000, 2500], [2, 1000, 3000]], 30)
  assert.deepEqual([...new Set(pressed_buttons(gesture_events(pad, 30)))], [5])
})

await test('a two-finger touchscreen keeps its first contact and never gestures', () => {
  const screen = multitouch({ direct: true })
  contact(screen, 1, 7, 1000, 1000, 0)
  contact(screen, 0, 8, 3000, 3000, 10)
  move(screen, [[1, 1200, 1200], [0, 3200, 3200]], 20)
  const moved = motion_event(screen, { x: 100, y: 100 }, 20)
  assert.equal(moved.x, scale(1200, 0, 4095, 1280), 'the first slot stays the pointer contact')
  assert.deepEqual(gesture_events(screen, 20), [], 'direct devices have no scroll or pinch mapping')
  move(screen, [[0, 2000, 2000]], 30)
  assert.equal(motion_event(screen, moved, 30), null, 'a later slot never steals the pointer')
})

await test('a pen tip is button 1 and stylus buttons are 3 and 2', () => {
  const tablet = pen()
  assert.deepEqual(report(tablet, EV_KEY, BTN_TOOL_PEN, 1), [], 'proximity is not a click')
  assert.deepEqual(pressed_buttons(report(tablet, EV_KEY, BTN_TOUCH, 1)), [1])
  assert.deepEqual(pressed_buttons(report(tablet, EV_KEY, BTN_TOUCH, 0)), [])
  assert.deepEqual(pressed_buttons(report(tablet, EV_KEY, BTN_STYLUS, 1)), [3])
  assert.deepEqual(pressed_buttons(report(tablet, EV_KEY, BTN_STYLUS, 0)), [])
  assert.deepEqual(pressed_buttons(report(tablet, EV_KEY, BTN_STYLUS2, 1)), [2])
  assert.deepEqual(pressed_buttons(report(tablet, EV_KEY, BTN_STYLUS2, 0)), [])
})

await test('pen proximity alone is a no-op and leaving releases held buttons', () => {
  const tablet = pen()
  assert.deepEqual(report(tablet, EV_KEY, BTN_TOOL_PEN, 1), [])
  assert.deepEqual(report(tablet, EV_KEY, BTN_TOOL_PEN, 0), [])
  report(tablet, EV_KEY, BTN_TOOL_PEN, 1)
  report(tablet, EV_KEY, BTN_STYLUS, 1)
  assert.deepEqual(report(tablet, EV_KEY, BTN_TOOL_PEN, 0), [{ type: 'button', button: 3, pressed: false, time: 0 }])
})

await test('a pen hovers with the pointer while the tip is up', () => {
  const tablet = pen()
  report(tablet, EV_KEY, BTN_TOOL_PEN, 1)
  abs_report(tablet, ABS_X, 1800)
  abs_report(tablet, ABS_Y, 1200)
  const x = scale(1800, 0, 3000, 1280)
  const y = scale(1200, 0, 2000, 800)
  assert.deepEqual(motion_event(tablet, { x: 0, y: 0 }, 5), {
    type: 'motion', x, y, dx: x, dy: y, time: 5,
  })
})

await test('a rubber tip is not a normal left click', () => {
  const tablet = pen()
  report(tablet, EV_KEY, BTN_TOOL_RUBBER, 1)
  assert.deepEqual(pressed_buttons(report(tablet, EV_KEY, BTN_TOUCH, 1)), [3])
  assert.deepEqual(pressed_buttons(report(tablet, EV_KEY, BTN_TOUCH, 0)), [])
})

await test('a relative mouse sharing a clickpad phys is dropped, a separate mouse is kept', () => {
  const phys = 'i2c-FTCS0038:00'
  const pad = multitouch({ phys, buttonpad: true, caps: { pointer: true, left: true, touch: true } })
  const companion = create_device({ phys, caps: { pointer: true, buttons: 1, left: true, relative: true } })
  const mouse = create_device({ phys: 'usb-0000:00:14.0-1/input0', caps: { pointer: true, buttons: 1, left: true, relative: true } })
  assert.equal(is_companion_mouse(companion, [pad, companion, mouse]), true, 'the firmware mouse is a companion')
  assert.equal(is_companion_mouse(mouse, [pad, companion, mouse]), false, 'a genuine mouse has its own phys')
  const kept = without_companion_mice([pad, companion, mouse])
  assert.equal(kept.length, 2)
  assert.equal(kept[0], pad)
  assert.equal(kept[1], mouse)
})

const EV_SYN = 0
const syn = (ms) => at(EV_SYN, 0, 0, ms)
const down = (slot, id, x, y, ms) => [
  at(EV_ABS, ABS_MT_SLOT, slot, ms),
  at(EV_ABS, ABS_MT_TRACKING_ID, id, ms),
  at(EV_ABS, ABS_MT_POSITION_X, x, ms),
  at(EV_ABS, ABS_MT_POSITION_Y, y, ms),
  syn(ms),
]
const finger = (slot, x, y, ms) => [
  at(EV_ABS, ABS_MT_SLOT, slot, ms),
  at(EV_ABS, ABS_MT_POSITION_X, x, ms),
  at(EV_ABS, ABS_MT_POSITION_Y, y, ms),
]
const liftoff_frame = (slot, ms) => [
  at(EV_ABS, ABS_MT_SLOT, slot, ms),
  at(EV_ABS, ABS_MT_TRACKING_ID, -1, ms),
  syn(ms),
]
const wheel_buttons = (events) => [...new Set(pressed_buttons(events))]
const real_pad = () => create_device({
  width: 2880,
  height: 1800,
  phys: 'i2c-FTCS0038:00',
  props: new Uint8Array([5]),
  abs: axes(info(0, 1481, 694), info(0, 911, 467), {
    xCode: ABS_MT_POSITION_X, yCode: ABS_MT_POSITION_Y, mt: true, tracking: true,
  }),
  caps: { pointer: true, touch: true, left: true, relative: false },
})
const session = (device) => {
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

await test('the pad property bitmap marks the clickpad as a buttonpad, not a touchscreen', () => {
  const abs = axes(info(0, 1481), info(0, 911))
  assert.deepEqual(device_flags(new Uint8Array([5]), abs, { touch: true, left: true }),
    { direct: false, buttonpad: true }, 'PROP=POINTER|BUTTONPAD is a clickpad')
  const pad = real_pad()
  assert.equal(pad.direct, false)
  assert.equal(pad.buttonpad, true)
})

await test('a SYN-framed one-finger contact moves the pointer and never scrolls', () => {
  const pad = real_pad()
  const { step } = session(pad)
  assert.equal(step(down(0, 11, 600, 400, 0), 0).moved, null, 'the first frame seeds the anchor')
  const moved = step([...finger(0, 700, 400, 8), syn(8)], 8)
  assert.ok(moved.moved !== null, 'the finger drives the pointer')
  assert.ok(moved.moved.x > 0, 'moving right moves the pointer right')
  assert.deepEqual(wheel_buttons(moved.gestures), [], 'one finger never emits wheel')
  step(liftoff_frame(0, 16), 16)
  assert.equal(pad.active.size, 0)
  assert.equal(contact_count(pad), 0)
})

await test('a SYN-framed two-finger gesture scrolls naturally and freezes the pointer', () => {
  const pad = real_pad()
  const { step } = session(pad)
  step(down(0, 1, 600, 400, 0), 0)
  step(down(1, 2, 800, 400, 0), 0)
  assert.equal(pad.active.size, 2)
  assert.equal(contact_count(pad), 2)
  const scrolled = step([
    ...finger(0, 600, 700, 16),
    ...finger(1, 800, 700, 16),
    syn(16),
  ], 16)
  assert.equal(scrolled.moved, null, 'two fingers do not move the pointer')
  assert.deepEqual(wheel_buttons(scrolled.gestures), [5], 'fingers moving down scroll down on the X default')
  step(liftoff_frame(0, 24), 24)
  step(liftoff_frame(1, 28), 28)
  assert.equal(pad.active.size, 0)
  const again = step([...down(0, 5, 500, 500, 32)], 32)
  assert.equal(again.moved, null, 'the new contact re-seeds the pointer anchor')
  const moved = step([...finger(0, 600, 500, 40), syn(40)], 40)
  assert.ok(moved.moved !== null, 'one finger drives the pointer after a gesture')
  assert.deepEqual(wheel_buttons(moved.gestures), [])
})

await test('a SYN-framed three-finger swipe uses the larger threshold and X direction', () => {
  const pad = real_pad()
  const { step } = session(pad)
  step(down(0, 1, 400, 400, 0), 0)
  step(down(1, 2, 600, 400, 0), 0)
  step(down(2, 3, 800, 400, 0), 0)
  assert.equal(pad.active.size, 3)
  const short = step([
    ...finger(0, 440, 400, 8),
    ...finger(1, 640, 400, 8),
    ...finger(2, 840, 400, 8),
    syn(8),
  ], 8)
  assert.deepEqual(wheel_buttons(short.gestures), [], 'a short swipe stays below the swipe detent')
  const swiped = step([
    ...finger(0, 590, 400, 16),
    ...finger(1, 790, 400, 16),
    ...finger(2, 990, 400, 16),
    syn(16),
  ], 16)
  assert.equal(swiped.moved, null, 'three fingers do not move the pointer')
  assert.deepEqual(wheel_buttons(swiped.gestures), [7], 'fingers moving right swipe the view right on the X default')
  step(liftoff_frame(0, 24), 24)
  step(liftoff_frame(1, 28), 28)
  step(liftoff_frame(2, 32), 32)
  assert.equal(pad.active.size, 0)
  assert.equal(contact_count(pad), 0)
})

await test('a tracking id that reappears in another slot releases the stale slot', () => {
  const pad = real_pad()
  const { step } = session(pad)
  step(down(0, 21, 600, 400, 0), 0)
  step([...down(1, 21, 620, 400, 8)], 8)
  assert.equal(pad.active.size, 1, 'the same contact cannot occupy two slots')
  assert.equal(contact_count(pad), 1)
  const moved = step([...finger(1, 700, 400, 16), syn(16)], 16)
  assert.ok(moved.moved !== null, 'one finger still moves the pointer')
  assert.deepEqual(wheel_buttons(moved.gestures), [], 'a stale slot cannot turn motion into scroll')
  step(liftoff_frame(1, 24), 24)
  assert.equal(pad.active.size, 0)
})

await test('a contact without a reported position cannot suppress the pointer or scroll', () => {
  const pad = real_pad()
  const { step } = session(pad)
  step(down(0, 31, 600, 400, 0), 0)
  step([
    at(EV_ABS, ABS_MT_SLOT, 1, 8),
    at(EV_ABS, ABS_MT_TRACKING_ID, 32, 8),
    syn(8),
  ], 8)
  assert.equal(pad.active.size, 2, 'both slots are tracked')
  assert.equal(contact_count(pad), 1, 'only the slot with a position is a live finger')
  assert.equal(step([...finger(0, 650, 400, 16), syn(16)], 16).moved, null, 'the new contact re-seeds the anchor')
  const moved = step([...finger(0, 700, 400, 24), syn(24)], 24)
  assert.ok(moved.moved !== null, 'the live finger still drives the pointer')
  assert.deepEqual(wheel_buttons(moved.gestures), [], 'a positionless slot is not a second finger')
  step(liftoff_frame(1, 28), 28)
  step(liftoff_frame(0, 32), 32)
  assert.equal(pad.active.size, 0)
})

const BTN_TOOL_DOUBLETAP = 0x14d
const BTN_TOOL_TRIPLETAP = 0x14e

await test('the kernel tool count prunes a phantom contact left by a missed lift', () => {
  const pad = real_pad()
  const { step } = session(pad)
  pad.active.add(1)
  pad.slots[1] = { id: 99, x: 700, y: 400, px: 1300, py: 800, last: 0 }
  step([
    ...down(0, 11, 600, 400, 0),
    at(EV_KEY, BTN_TOUCH, 1, 0),
    at(EV_KEY, BTN_TOOL_FINGER, 1, 0),
    syn(0),
  ], 0)
  assert.equal(pad.active.size, 1, 'the phantom slot is dropped')
  step([...finger(0, 650, 400, 8), syn(8)], 8)
  const moved = step([...finger(0, 700, 400, 16), syn(16)], 16)
  assert.ok(moved.moved !== null, 'the real finger drives the pointer')
  assert.deepEqual(wheel_buttons(moved.gestures), [], 'one finger never scrolls')
})

await test('a BTN_TOUCH release clears contacts whose lifts were missed', () => {
  const pad = real_pad()
  contact(pad, 0, 11, 600, 400, 0)
  pad.active.add(1)
  pad.slots[1] = { id: 99, x: 700, y: 400, px: 1300, py: 800, last: 0 }
  feed(pad, [at(EV_KEY, BTN_TOUCH, 0, 10), syn(10)])
  assert.equal(pad.active.size, 0, 'the last contact release clears every slot')
  assert.equal(pad.toolFingers, 0)
})

await test('a spurious second contact without a tool bit does not scroll', () => {
  const pad = real_pad()
  const { step } = session(pad)
  step([
    ...down(0, 51, 600, 400, 0),
    at(EV_KEY, BTN_TOUCH, 1, 0),
    at(EV_KEY, BTN_TOOL_FINGER, 1, 0),
    syn(0),
  ], 0)
  step(down(1, 52, 900, 400, 8), 8)
  assert.equal(pad.active.size, 2, 'the spurious slot exists')
  assert.equal(finger_count(pad), 1, 'but the kernel still reports one finger')
  step([...finger(0, 650, 450, 16), syn(16)], 16)
  const moved = step([...finger(0, 700, 500, 24), syn(24)], 24)
  assert.ok(moved.moved !== null, 'the real finger still moves the pointer')
  assert.deepEqual(wheel_buttons(moved.gestures), [], 'one finger never scrolls')
})

await test('DOUBLETAP prunes to two fingers and two-finger scroll still works', () => {
  const pad = real_pad()
  const { step } = session(pad)
  pad.active.add(2)
  pad.slots[2] = { id: 99, x: 900, y: 400, px: 1500, py: 800, last: 0 }
  step([
    ...down(0, 41, 600, 400, 0),
    ...down(1, 42, 800, 400, 0),
    at(EV_KEY, BTN_TOUCH, 1, 0),
    at(EV_KEY, BTN_TOOL_FINGER, 0, 0),
    at(EV_KEY, BTN_TOOL_DOUBLETAP, 1, 0),
    syn(0),
  ], 0)
  assert.equal(pad.active.size, 2, 'the third contact is a phantom')
  const scrolled = step([
    ...finger(0, 600, 700, 16),
    ...finger(1, 800, 700, 16),
    syn(16),
  ], 16)
  assert.equal(scrolled.moved, null, 'two fingers do not move the pointer')
  assert.deepEqual(wheel_buttons(scrolled.gestures), [5], 'two fingers scroll down while moving down')
})
