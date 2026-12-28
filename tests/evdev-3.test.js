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
