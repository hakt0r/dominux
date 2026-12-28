// wayland-idle — idle inhibition and ext-idle-notify deadlines on the poll timer.

import { assert, test } from 'test:runner'
import { create_idle_bridge } from '../src/wayland/idle.js'
import { EVENT_TYPES } from '../src/wayland/events.js'

const event = (type, fields = {}) => ({
  type,
  a: 0,
  b: 0,
  c: 0,
  d: 0,
  width: 0,
  height: 0,
  stride: 0,
  format: 0,
  fd: -1,
  text: '',
  ...fields,
})

const setup = ({ surfaces = new Map([[7, { id: 7, mapped: true }]]) } = {}) => {
  const calls = []
  let now = 1000
  const state = {
    waylandSurfaces: surfaces,
    backend: { display: { poll_timeout: () => 60000 } },
  }
  const host = {
    call: (name, ...args) => {
      calls.push([name, ...args])
      return 0
    },
  }
  const bridge = create_idle_bridge(state, host, { now: () => now })
  return { state, calls, bridge, at: (value) => (now = value) }
}

await test('a notification idles at its timeout, wakes the poll loop and resumes on activity', () => {
  const { state, calls, bridge, at } = setup()
  bridge.handle(event(EVENT_TYPES.IDLE_NOTIFICATION, { a: 1, b: 5000, c: 0 }))
  assert.equal(bridge.timeout(1000), 5000)
  assert.equal(state.backend.display.poll_timeout(null, 1000), 5000)
  at(5999)
  bridge.pump()
  assert.deepEqual(calls, [], 'not idle before the deadline')
  at(6000)
  bridge.pump()
  assert.deepEqual(calls, [['idle_notification_idled', 1]])
  assert.equal(bridge.timeout(6000), Infinity, 'an idle notification has no deadline')
  bridge.pump()
  assert.deepEqual(calls, [['idle_notification_idled', 1]], 'idled is sent once')
  bridge.note_activity(7000)
  assert.deepEqual(calls, [['idle_notification_idled', 1], ['idle_notification_resumed', 1]])
  assert.equal(bridge.timeout(7000), 5000)
  bridge.note_activity(7100)
  assert.equal(calls.length, 2, 'activity while not idle sends no resumed event')
})

await test('a zero timeout idles on the next pump and the flush pump shares the loop wakeup', async () => {
  const { state, calls, bridge, at } = setup()
  bridge.handle(event(EVENT_TYPES.IDLE_NOTIFICATION, { a: 2, b: 0, c: 1 }))
  assert.equal(bridge.timeout(1000), 0)
  assert.equal(state.backend.display.poll_timeout(null, 1000), 0)
  await state.flushReadbacks(state)
  assert.deepEqual(calls, [['idle_notification_idled', 2]])
  at(2000)
  bridge.note_activity()
  assert.deepEqual(calls.at(-1), ['idle_notification_resumed', 2])
})

await test('an idle inhibitor blocks normal notifications but not input-idle ones', () => {
  const { calls, bridge, at } = setup()
  bridge.handle(event(EVENT_TYPES.IDLE_INHIBIT, { a: 4, b: 7 }))
  assert.equal(bridge.inhibited(), true)
  bridge.handle(event(EVENT_TYPES.IDLE_NOTIFICATION, { a: 1, b: 1000, c: 0 }))
  bridge.handle(event(EVENT_TYPES.IDLE_NOTIFICATION, { a: 2, b: 1000, c: 1 }))
  at(3000)
  bridge.pump()
  assert.deepEqual(calls, [['idle_notification_idled', 2]])
  assert.equal(bridge.timeout(3000), Infinity, 'only the inhibited notification would remain')
  bridge.handle(event(EVENT_TYPES.IDLE_INHIBIT, { a: 4, b: -1 }))
  assert.equal(bridge.inhibited(), false)
  bridge.pump()
  assert.deepEqual(calls, [['idle_notification_idled', 2], ['idle_notification_idled', 1]])
})

await test('an inhibitor on an unmapped surface is ignored and destroy removes the deadline', () => {
  const hidden = new Map([[7, { id: 7, mapped: false }]])
  const { calls, bridge, at } = setup({ surfaces: hidden })
  bridge.handle(event(EVENT_TYPES.IDLE_INHIBIT, { a: 4, b: 7 }))
  assert.equal(bridge.inhibited(), false)
  bridge.handle(event(EVENT_TYPES.IDLE_NOTIFICATION, { a: 1, b: 1000, c: 0 }))
  at(3000)
  bridge.pump()
  assert.deepEqual(calls, [['idle_notification_idled', 1]])
  bridge.handle(event(EVENT_TYPES.IDLE_NOTIFICATION, { a: 2, b: 1000, c: 0 }))
  bridge.handle(event(EVENT_TYPES.IDLE_NOTIFICATION_DEL, { a: 2 }))
  assert.equal(bridge.timeout(3000), Infinity)
  assert.equal(bridge.notifications.has(2), false)
})
