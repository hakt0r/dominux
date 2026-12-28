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
  assert.deepEqual(
    [...new Set(pressed_buttons(events))],
    [5],
    'X default scrolling moves the view down for fingers moving down',
  )
})
await test('two fingers scrolling sideways emit horizontal wheel detents', () => {
  const pad = buttonpad()
  contact(pad, 0, 1, 1000, 1000, 0)
  contact(pad, 1, 2, 1000, 2000, 10)
  gesture_events(pad, 10)
  move(pad, [[0, 1600, 1000], [1, 1600, 2000]], 20)
  const events = gesture_events(pad, 20)
  assert.deepEqual(
    [...new Set(pressed_buttons(events))],
    [7],
    'X default scrolling moves the view right for fingers moving right',
  )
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
  assert.deepEqual(
    keys.map((item) => [item.keycode, item.pressed]),
    [[37, true], [37, false]],
    'Ctrl brackets the detents',
  )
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
    type: 'motion',
    x,
    y,
    dx: x,
    dy: y,
    time: 5,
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
  const mouse = create_device({
    phys: 'usb-0000:00:14.0-1/input0',
    caps: { pointer: true, buttons: 1, left: true, relative: true },
  })
  assert.equal(is_companion_mouse(companion, [pad, companion, mouse]), true, 'the firmware mouse is a companion')
  assert.equal(is_companion_mouse(mouse, [pad, companion, mouse]), false, 'a genuine mouse has its own phys')
  const kept = without_companion_mice([pad, companion, mouse])
  assert.equal(kept.length, 2)
  assert.equal(kept[0], pad)
  assert.equal(kept[1], mouse)
})
await test('the pad property bitmap marks the clickpad as a buttonpad, not a touchscreen', () => {
  const abs = axes(info(0, 1481), info(0, 911))
  assert.deepEqual(device_flags(new Uint8Array([5]), abs, { touch: true, left: true }), {
    direct: false,
    buttonpad: true,
  }, 'PROP=POINTER|BUTTONPAD is a clickpad')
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
