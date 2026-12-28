// evdev — pure translation and absolute/relative pointer logic. The ioctl
// decoding is exercised on real hardware; these tests pin the arithmetic and
// the multi-touch/touchpad state machine.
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
import {
  ABS_MT_POSITION_X,
  ABS_MT_POSITION_Y,
  ABS_MT_SLOT,
  ABS_MT_TRACKING_ID,
  abs_report,
  ABS_X,
  ABS_Y,
  at,
  axes,
  BTN_LEFT,
  BTN_STYLUS,
  BTN_STYLUS2,
  BTN_TOOL_DOUBLETAP,
  BTN_TOOL_FINGER,
  BTN_TOOL_PEN,
  BTN_TOOL_RUBBER,
  BTN_TOOL_TRIPLETAP,
  BTN_TOUCH,
  buttonpad,
  contact,
  device_slot,
  down,
  EV_ABS,
  EV_KEY,
  EV_REL,
  EV_SYN,
  event,
  feed,
  finger,
  info,
  liftoff,
  liftoff_frame,
  move,
  multitouch,
  pen,
  pressed_buttons,
  real_pad,
  REL_HWHEEL,
  REL_WHEEL,
  REL_X,
  REL_Y,
  report,
  session,
  syn,
  tap_pad,
  touch_delta,
  touchpad,
  wheel_buttons,
} from './evdev-helpers.js'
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
