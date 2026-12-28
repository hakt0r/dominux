// wayland-constraints — pointer constraints, relative pointer deltas and the
// seat's lock/confine motion gating.

import { assert, test } from 'test:runner'
import { clamp_to_region, create_constraint_bridge, region_contains } from '../src/wayland/constraints.js'
import { EVENT_TYPES } from '../src/wayland/events.js'
import { create_relative_pointer_bridge, encode_motion, split_utime } from '../src/wayland/relative_pointer.js'
import { create_seat } from '../src/wayland/seat.js'

const recorder = ({ supported = [] } = {}) => {
  const calls = []
  const has = new Set(supported)
  return {
    calls,
    now: () => 1000,
    has: (name) => has.has(name),
    call: (name, ...args) => {
      calls.push([name, ...args])
      return 0
    },
  }
}

const surface = (id, x, y, width, height) => ({ id, window: 0x300 + id, x, y, width, height, mapped: true })

await test('constraint events track region, hint, lock/confine state and lifetime', async () => {
  const host = recorder()
  const warps = []
  const bridge = create_constraint_bridge({}, host, { warp: (value) => warps.push(value) })
  bridge.handle({ type: EVENT_TYPES.POINTER_CONSTRAINT, a: 7, b: 11, c: 1, d: 1 })
  bridge.handle({ type: EVENT_TYPES.CONSTRAINT_REGION, a: 11, b: 7, c: -1, d: -1, width: 0, height: 0, format: 1 })
  bridge.handle({ type: EVENT_TYPES.CONSTRAINT_REGION, a: 11, b: 7, c: 10, d: 20, width: 30, height: 40 })
  assert.deepEqual(bridge.constraints.get(11).region, [{ x: 10, y: 20, width: 30, height: 40 }])
  bridge.handle({ type: EVENT_TYPES.CONSTRAINT_HINT, a: 11, b: 7, c: 64 * 256, d: 32 * 256 })
  assert.deepEqual(bridge.constraints.get(11).hint, { x: 64, y: 32 })
  assert.equal(await Promise.resolve(bridge.activate(11, true)).then((record) => record.active), true)
  assert.deepEqual(host.calls, [['pointer_constraint_activate', 11, 1]])
  const record = await bridge.activate(11, false)
  assert.equal(record.active, false)
  assert.equal(record.defunct, true, 'a oneshot constraint is defunct after deactivation')
  assert.deepEqual(warps, [{ surface: 7, id: 11, x: 64, y: 32 }], 'unlock warps to the cursor hint')
  assert.equal(await bridge.activate(11, true), null, 'a defunct oneshot object can no longer activate')
})

await test('a persistent constraint reactivates on pointer entry and deactivates on leave', async () => {
  let active = false
  const bridge = create_constraint_bridge({}, {
    call: (name, id, value) => {
      assert.equal(name, 'pointer_constraint_activate')
      active = value === 1
      return 0
    },
  })
  bridge.handle({ type: EVENT_TYPES.POINTER_CONSTRAINT, a: 4, b: 2, c: 2, d: 2 })
  bridge.handle({ type: EVENT_TYPES.CONSTRAINT_REGION, a: 2, b: 4, c: -1, d: -1, width: 0, height: 0, format: 1 })
  bridge.handle({ type: EVENT_TYPES.CONSTRAINT_REGION, a: 2, b: 4, c: 0, d: 0, width: 100, height: 100 })
  await bridge.enter(4, 50, 50)
  assert.equal(active, true)
  assert.equal(bridge.constraints.get(2).active, true)
  assert.equal(bridge.is_confined(4), true)
  await bridge.leave(4)
  assert.equal(active, false)
  assert.equal(bridge.constraints.get(2).defunct, false, 'persistent constraints stay usable')
})

await test('regions clamp a confined point to the closest rect', () => {
  const rects = [{ x: 10, y: 10, width: 20, height: 20 }, { x: 100, y: 100, width: 20, height: 20 }]
  assert.equal(region_contains(rects, 15, 15), true)
  assert.equal(region_contains(rects, 90, 90), false)
  assert.deepEqual(clamp_to_region(rects, 5, 5), { x: 10, y: 10 })
  assert.deepEqual(clamp_to_region(rects, 130, 130), { x: 119, y: 119 })
  assert.deepEqual(clamp_to_region(null, 500, 400, { width: 100, height: 80 }), { x: 99, y: 79 })
})

await test('a locked pointer suppresses wl_pointer motion and emits relative deltas', async () => {
  const host = recorder({ supported: ['pointer_frame', 'relative_motion'] })
  const constraints = create_constraint_bridge({}, host)
  const seat = create_seat(host, { constraints })
  seat.pointer_enter(1, 0, 0)
  constraints.handle({ type: EVENT_TYPES.POINTER_CONSTRAINT, a: 1, b: 5, c: 1, d: 2 })
  await constraints.activate(5, true)
  host.calls.length = 0
  seat.motion(12, -4)
  assert.deepEqual(host.calls, [
    ['relative_motion', 1, 1000, 12 * 256, -4 * 256, 12 * 256, -4 * 256],
  ], 'locked motion is relative-only and fixed-point')
  assert.equal(seat.pointer_surface(), 1)
})

await test('a confined pointer clamps motion into its region and stays inside', async () => {
  const host = recorder({ supported: ['pointer_frame'] })
  const constraints = create_constraint_bridge({}, host)
  const seat = create_seat(host, { constraints })
  const state = { waylandSurfaces: new Map([[1, surface(1, 0, 0, 200, 200)]]) }
  seat.pointer_at(state, 20, 20)
  constraints.handle({ type: EVENT_TYPES.POINTER_CONSTRAINT, a: 1, b: 6, c: 2, d: 2 })
  constraints.handle({ type: EVENT_TYPES.CONSTRAINT_REGION, a: 6, b: 1, c: -1, d: -1, width: 0, height: 0, format: 1 })
  constraints.handle({ type: EVENT_TYPES.CONSTRAINT_REGION, a: 6, b: 1, c: 10, d: 10, width: 30, height: 30 })
  await constraints.activate(6, true)
  host.calls.length = 0
  seat.motion(190, 190)
  assert.deepEqual(host.calls, [
    ['pointer_motion', 1, 1000, 39, 39],
    ['pointer_frame', 1],
  ])
  host.calls.length = 0
  seat.pointer_at(state, 190, 190)
  assert.deepEqual(host.calls, [
    ['pointer_motion', 1, 1000, 39, 39],
    ['pointer_frame', 1],
  ])
})

await test('relative pointer encodes fixed deltas and splits microsecond uptime', async () => {
  assert.deepEqual(split_utime(1000), { hi: 0, lo: 1000000 })
  assert.deepEqual(encode_motion(2.5, -1.25), {
    dx: 640,
    dy: -320,
    dxUnaccel: 640,
    dyUnaccel: -320,
  })
  const calls = []
  const bridge = create_relative_pointer_bridge({ call: (name, ...args) => (calls.push([name, ...args]), 0) })
  await bridge.motion(3, -2, { timeMs: 12, dxUnaccel: 2, dyUnaccel: -1 })
  assert.deepEqual(calls, [['relative_motion', 1, 12, 768, -512, 512, -256]])
})
