// wayland-gestures — swipe/pinch/hold command encoding and seat forwarding.

import { assert, test } from 'test:runner'
import { create_gesture_bridge } from '../src/wayland/gestures.js'
import { create_seat } from '../src/wayland/seat.js'

const recorder = ({ supported = [] } = {}) => {
  const calls = []
  const has = new Set(supported)
  return {
    calls,
    now: () => 5000,
    has: (name) => has.has(name),
    call: (name, ...args) => {
      calls.push([name, ...args])
      return 0
    },
  }
}

await test('gesture bridge encodes swipe, pinch and hold with fixed-point deltas', async () => {
  const host = recorder()
  const bridge = create_gesture_bridge(host)
  await bridge.swipe_begin(10, 3)
  await bridge.swipe_update(11, 2, -1)
  await bridge.swipe_end(12, 0)
  await bridge.pinch_begin(20, 2)
  await bridge.pinch_update(21, 0.5, -0.25, 1.5, 90)
  await bridge.pinch_end(22, 1)
  await bridge.hold_begin(30, 4)
  await bridge.hold_end(31, 0)
  assert.deepEqual(host.calls, [
    ['gesture_swipe_begin', 1, 10, 3],
    ['gesture_swipe_update', 1, 11, 512, -256],
    ['gesture_swipe_end', 1, 12, 0],
    ['gesture_pinch_begin', 1, 20, 2],
    ['gesture_pinch_update', 1, 21, 128, -64, 384, 23040],
    ['gesture_pinch_end', 1, 22, 1],
    ['gesture_hold_begin', 1, 30, 4],
    ['gesture_hold_end', 1, 31, 0],
  ])
})

await test('touchpad gesture updates begin lazily and end with a finish hint', async () => {
  const host = recorder()
  const bridge = create_gesture_bridge(host)
  await bridge.touchpad({ type: 'gesture', scrollX: 10, scrollY: -5 }, { timeMs: 100, fingers: 3 })
  await bridge.touchpad({ type: 'gesture', scrollX: 10, scrollY: -5 }, { timeMs: 101, finish: true })
  assert.deepEqual(host.calls, [
    ['gesture_swipe_begin', 1, 100, 3],
    ['gesture_swipe_update', 1, 100, 2560, -1280],
    ['gesture_swipe_update', 1, 101, 2560, -1280],
    ['gesture_swipe_end', 1, 101, 0],
  ])
  host.calls.length = 0
  await bridge.touchpad({ type: 'pinch', detents: 2 }, { timeMs: 200 })
  await bridge.touchpad({ type: 'pinch', detents: 0 }, { timeMs: 201, finish: true, cancelled: 1 })
  assert.equal(host.calls[0][0], 'gesture_pinch_begin')
  assert.equal(host.calls[1][0], 'gesture_pinch_update')
  assert.deepEqual(host.calls.at(-1), ['gesture_pinch_end', 1, 201, 1])
})

await test('the seat forwards gestures only while a pointer is focused', () => {
  const host = recorder({
    supported: [
      'gesture_swipe_begin',
      'gesture_swipe_update',
      'gesture_swipe_end',
      'gesture_pinch_begin',
      'gesture_pinch_end',
      'gesture_hold_begin',
      'gesture_hold_end',
    ],
  })
  const seat = create_seat(host)
  seat.swipe_begin(10, 3)
  assert.deepEqual(host.calls, [], 'no pointer focus suppresses gestures')
  seat.pointer_enter(1, 0, 0)
  host.calls.length = 0
  seat.swipe_begin(10, 3)
  seat.swipe_update(11, 1, 2)
  seat.swipe_end(12)
  seat.pinch_begin(20, 2)
  seat.pinch_end(21)
  seat.hold_begin(30, 4)
  seat.hold_end(31)
  assert.deepEqual(host.calls, [
    ['gesture_swipe_begin', 1, 10, 3],
    ['gesture_swipe_update', 1, 11, 256, 512],
    ['gesture_swipe_end', 1, 12, 0],
    ['gesture_pinch_begin', 1, 20, 2],
    ['gesture_pinch_end', 1, 21, 0],
    ['gesture_hold_begin', 1, 30, 4],
    ['gesture_hold_end', 1, 31, 0],
  ])
})
