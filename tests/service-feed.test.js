import { assert, test } from 'test:runner'
import { create_event_hub, failure_event, state_event, transitions_of } from '../src/service/events.js'
import { attach_service_feed, feed_lines_of, feed_unit_name } from '../src/service/feed.js'

await test('state transitions emit only when active or sub state changes', () => {
  const previous = { name: 'dbus', active: 'inactive', sub: 'dead', lastError: null, exitCode: null }
  assert.equal(state_event(previous, { ...previous, status: 'busy' }), null)
  const activating = { ...previous, active: 'activating', sub: 'start' }
  const event = state_event(previous, activating)
  assert.equal(event.type, 'state')
  assert.equal(event.old, 'inactive')
  assert.equal(event.new, 'activating')
  assert.deepEqual(transitions_of(previous, activating).map((item) => item.type), ['state'])
  const failed = { ...activating, active: 'failed', sub: 'failed', lastError: 'spawn-failed', exitCode: 2 }
  const events = transitions_of(activating, failed)
  assert.deepEqual(events.map((item) => item.type), ['state', 'failed'])
  assert.equal(events[1].reason, 'spawn-failed')
  assert.equal(events[1].exitCode, 2)
  assert.equal(failure_event(failed, failed), null)
})

await test('the event hub delivers to subscribers and isolates throwing listeners', () => {
  const hub = create_event_hub()
  const seen = []
  hub.subscribe(() => {
    throw new Error('listener boom')
  })
  const off = hub.subscribe((event) => seen.push(event))
  hub.emit({ type: 'state', name: 'a' })
  assert.equal(seen.length, 1)
  off()
  hub.emit({ type: 'state', name: 'b' })
  assert.equal(seen.length, 1)
  assert.equal(hub.size(), 1)
})

await test('service transitions map to boot feed lines without systemd', () => {
  assert.equal(feed_unit_name('dbus'), 'dominux-dbus.service')
  assert.equal(feed_unit_name('dominux-dbus.service'), 'dominux-dbus.service')
  assert.deepEqual(feed_lines_of({ type: 'state', name: 'dbus', new: 'active' }), ['Started dominux-dbus.service'])
  assert.deepEqual(feed_lines_of({ type: 'state', name: 'dbus', new: 'activating' }), ['Starting dominux-dbus.service'])
  assert.deepEqual(feed_lines_of({ type: 'state', name: 'dbus', new: 'failed' }), ['Failed dominux-dbus.service'])
  assert.deepEqual(feed_lines_of({ type: 'state', name: 'dbus', new: 'inactive' }), [])
  assert.deepEqual(feed_lines_of({ type: 'failed', name: 'dbus', reason: 'start-limit-hit' }), [])
  const hub = create_event_hub()
  const pushed = []
  const off = attach_service_feed({ events: hub, push: (line) => pushed.push(line) })
  hub.emit({ type: 'state', name: 'audio', new: 'active' })
  hub.emit({ type: 'failed', name: 'audio', reason: 'start-limit-hit' })
  hub.emit({ type: 'state', name: 'audio', new: 'failed' })
  assert.deepEqual(pushed, ['Started dominux-audio.service', 'Failed dominux-audio.service'])
  off()
  hub.emit({ type: 'state', name: 'audio', new: 'active' })
  assert.equal(pushed.length, 2)
  assert.equal(typeof attach_service_feed({}), 'function')
})
