// wayland-touch — wl_touch down/motion/up/frame/cancel, seat capabilities and
// hotplug, and the seat's touch forwarding helpers.

import { test, assert } from 'test:runner'
import { create_seat } from '../src/wayland/seat.js'
import {
  KEYBOARD, POINTER, TOUCH, capabilities_of, create_touch_bridge, has_touch,
} from '../src/wayland/touch.js'

const recorder = ({ supported = [] } = {}) => {
  const calls = []
  const has = new Set(supported)
  return {
    calls,
    now: () => 2000,
    has: (name) => has.has(name),
    call: (name, ...args) => {
      calls.push([name, ...args])
      return 0
    },
  }
}

await test('touch bridge emits down, motion, up, frame and cancel in order', async () => {
  const host = recorder()
  const bridge = create_touch_bridge(host)
  assert.equal(await bridge.down(3, 0, 10, 20, 100), 0)
  assert.equal(await bridge.motion(0, 15, 25, 110), 0)
  assert.equal(await bridge.up(0, 120), 0)
  assert.equal(await bridge.frame(), 0)
  assert.equal(await bridge.down(3, 1, 30, 40, 130), 0)
  assert.equal(await bridge.cancel(), 0)
  assert.deepEqual(host.calls, [
    ['touch_down', 1, 3, 100, 0, 10, 20],
    ['touch_motion', 1, 110, 0, 15, 25],
    ['touch_up', 1, 120, 0],
    ['touch_frame', 1],
    ['touch_down', 1, 3, 130, 1, 30, 40],
    ['touch_cancel', 1],
  ])
  assert.equal(bridge.points.size, 0)
})

await test('seat capabilities combine pointer, keyboard and touch bits and hotplug broadcasts', async () => {
  assert.equal(capabilities_of({}), POINTER | KEYBOARD)
  assert.equal(capabilities_of({ touch: true }), POINTER | KEYBOARD | TOUCH)
  assert.equal(has_touch(TOUCH), true)
  assert.equal(has_touch(POINTER | KEYBOARD), false)
  const host = recorder()
  const bridge = create_touch_bridge(host)
  assert.equal(bridge.has_touch(), true)
  await bridge.hotplug(false)
  assert.deepEqual(host.calls.at(-1), ['seat_capabilities', 1, POINTER | KEYBOARD])
  assert.equal(bridge.has_touch(), false)
  await bridge.hotplug(true)
  assert.deepEqual(host.calls.at(-1), ['seat_capabilities', 1, POINTER | KEYBOARD | TOUCH])
  assert.equal(bridge.has_touch(), true)
})

await test('removing the touch capability cancels active points before hotplug', async () => {
  const host = recorder()
  const bridge = create_touch_bridge(host)
  await bridge.down(3, 0, 1, 2, 50)
  host.calls.length = 0
  await bridge.hotplug(false)
  assert.deepEqual(host.calls.map(([name]) => name), ['touch_cancel', 'seat_capabilities'])
  assert.equal(bridge.points.size, 0)
})

await test('the seat forwards touch methods with the same argument order', () => {
  const host = recorder({
    supported: ['touch_down', 'touch_motion', 'touch_up', 'touch_frame', 'touch_cancel', 'seat_capabilities'],
  })
  const seat = create_seat(host)
  seat.touch_down(3, 0, 10, 20, 100)
  seat.touch_motion(0, 15, 25, 110)
  seat.touch_up(0, 120)
  seat.touch_frame()
  seat.touch_cancel()
  seat.set_capabilities(POINTER | KEYBOARD | TOUCH)
  assert.deepEqual(host.calls, [
    ['touch_down', 1, 3, 100, 0, 10, 20],
    ['touch_motion', 1, 110, 0, 15, 25],
    ['touch_up', 1, 120, 0],
    ['touch_frame', 1],
    ['touch_cancel', 1],
    ['seat_capabilities', 1, 7],
  ])
})
