// drm-event — DRM_EVENT_FLIP_COMPLETE parsing and the MSC fallback used when
// the driver reports sequence 0 (nvidia-drm).

import { test, assert } from 'test:runner'
import { parse_flip_event } from '../src/backend/drm_atomic.js'
import { resolve_flip_msc } from '../src/backend/display.js'

const event_bytes = ({ type = 2, length = 32, userData = 0n, tvSec = 10, tvUsec = 20, frame = 30, crtc = 40 } = {}) => {
  const bytes = new Uint8Array(32)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, type, true)
  view.setUint32(4, length, true)
  view.setBigUint64(8, userData, true)
  view.setUint32(16, tvSec, true)
  view.setUint32(20, tvUsec, true)
  view.setUint32(24, frame, true)
  view.setUint32(28, crtc, true)
  return bytes.slice(0, Math.min(length, 32))
}

await test('a flip event carries the vblank timestamp and sequence at the UAPI offsets', () => {
  const bytes = event_bytes({ userData: 9n, tvSec: 350164, tvUsec: 999390, frame: 1234, crtc: 201 })
  const event = parse_flip_event(bytes)
  assert.equal(event.type, 2, 'DRM_EVENT_FLIP_COMPLETE')
  assert.equal(event.tvSec, 350164, 'tv_sec at offset 16')
  assert.equal(event.tvUsec, 999390, 'tv_usec at offset 20')
  assert.equal(event.frame, 1234, 'sequence at offset 24')
})

await test('a driver that reports sequence 0 still yields the event and its UST', () => {
  const event = parse_flip_event(event_bytes({ tvSec: 7, tvUsec: 8, frame: 0 }))
  assert.ok(event !== null, 'the event is parsed')
  assert.equal(event.frame, 0, 'sequence zero is preserved')
  assert.equal(event.tvUsec, 8, 'the timestamp is still usable')
})

await test('the parser ignores other event types and short buffers', () => {
  assert.equal(parse_flip_event(event_bytes({ type: 1 })), null, 'vblank event, not flip complete')
  assert.equal(parse_flip_event(event_bytes().subarray(0, 31)), null, 'truncated event')
  assert.equal(parse_flip_event(event_bytes({ length: 16 })), null, 'length below drm_event_vblank')
})

await test('the parser reads an event at an offset inside a batched read', () => {
  const first = event_bytes({ frame: 5 })
  const second = event_bytes({ frame: 6, tvUsec: 99 })
  const bytes = new Uint8Array(first.length + second.length)
  bytes.set(first, 0)
  bytes.set(second, first.length)
  assert.equal(parse_flip_event(bytes, 0).frame, 5)
  assert.equal(parse_flip_event(bytes, first.length).frame, 6)
  assert.equal(parse_flip_event(bytes, first.length).tvUsec, 99)
})

const display = () => ({
  backend: { kms: { mode: { vrefresh: 60 } }, lastFlip: null },
  presentClock: { origin: 0, ust: 1000000, period: 16667, real: false },
})

const period = 16667

await test('a real kernel sequence anchors the clock and wins', () => {
  const state = display()
  const msc = resolve_flip_msc(state, { frame: 900 }, 5000000)
  assert.equal(msc, 900, 'the kernel sequence is used verbatim')
  assert.deepEqual(state.backend.lastFlip, { msc: 900, ust: 5000000 })
})

await test('a regressed kernel sequence still advances monotonically', () => {
  const state = display()
  resolve_flip_msc(state, { frame: 900 }, 5000000)
  assert.equal(resolve_flip_msc(state, { frame: 899 }, 5000000 + period), 901)
})

await test('sequence 0 falls back to an internal counter advanced by the event UST', () => {
  const state = display()
  const first = resolve_flip_msc(state, { frame: 0 }, 1000000 + 5 * period)
  assert.equal(first, 5, 'the first flip continues the extrapolated clock')
  const second = resolve_flip_msc(state, { frame: 0 }, 1000000 + 6 * period)
  assert.equal(second, 6, 'one vblank later advances by one')
  const jumped = resolve_flip_msc(state, { frame: 0 }, 1000000 + 12 * period)
  assert.equal(jumped, 12, 'a skipped idle interval advances by the elapsed vblanks')
  const never_back = resolve_flip_msc(state, { frame: 0 }, 1000000 + 12 * period)
  assert.equal(never_back, 13, 'a repeated timestamp still moves forward')
})
