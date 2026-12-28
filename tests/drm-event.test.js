// drm-event — DRM event parsing (flip, vblank and hotplug) and the MSC fallback
// used when the driver reports sequence 0 (nvidia-drm).

import { assert, test } from 'test:runner'
import { DRM_EVENT_FLIP_COMPLETE, DRM_EVENT_HOTPLUG, DRM_EVENT_VBLANK } from '../src/backend/drm_common.js'
import { drm_event_key, flip_crtc_id, parse_drm_events, parse_flip_event } from '../src/backend/drm_atomic.js'
import { resolve_flip_msc } from '../src/backend/display.js'

const event_bytes = (
  { type = DRM_EVENT_FLIP_COMPLETE, length = 32, userData = 0n, tvSec = 10, tvUsec = 20, frame = 30, crtc = 40 } = {},
) => {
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

const hotplug_bytes = ({ type = DRM_EVENT_HOTPLUG, length = 8 } = {}) => {
  const bytes = new Uint8Array(8)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, type, true)
  view.setUint32(4, length, true)
  return bytes
}

const batch = (...parts) => {
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    bytes.set(part, offset)
    offset += part.length
  }
  return bytes
}

await test('a flip event carries the vblank timestamp, sequence and crtc at the UAPI offsets', () => {
  const bytes = event_bytes({ userData: 9n, tvSec: 350164, tvUsec: 999390, frame: 1234, crtc: 201 })
  const event = parse_flip_event(bytes)
  assert.equal(event.type, DRM_EVENT_FLIP_COMPLETE, 'DRM_EVENT_FLIP_COMPLETE')
  assert.equal(event.length, 32, 'length at offset 4')
  assert.equal(event.userData, 9n, 'user_data at offset 8')
  assert.equal(event.tvSec, 350164, 'tv_sec at offset 16')
  assert.equal(event.tvUsec, 999390, 'tv_usec at offset 20')
  assert.equal(event.ust, 350164999390, 'the UST combines tv_sec and tv_usec')
  assert.equal(event.frame, 1234, 'sequence at offset 24')
  assert.equal(event.crtcId, 201, 'crtc_id at offset 28')
})

await test('a driver that reports sequence 0 still yields the event and its UST', () => {
  const event = parse_flip_event(event_bytes({ tvSec: 7, tvUsec: 8, frame: 0 }))
  assert.ok(event !== null, 'the event is parsed')
  assert.equal(event.frame, 0, 'sequence zero is preserved')
  assert.equal(event.tvUsec, 8, 'the timestamp is still usable')
})

await test('the parser ignores other event types and short buffers', () => {
  assert.equal(parse_flip_event(event_bytes({ type: DRM_EVENT_VBLANK })), null, 'vblank event, not flip complete')
  assert.equal(parse_flip_event(event_bytes().subarray(0, 31)), null, 'truncated event')
  assert.equal(parse_flip_event(event_bytes({ length: 16 })), null, 'length below drm_event_vblank')
})

await test('a hotplug event is parsed as its 8-byte header instead of being dropped', () => {
  const events = parse_drm_events(hotplug_bytes())
  assert.equal(events.length, 1, 'one event')
  assert.equal(events[0].type, DRM_EVENT_HOTPLUG, 'type at offset 0')
  assert.equal(events[0].length, 8, 'length at offset 4')
  assert.equal(events[0].crtcId, undefined, 'hotplug carries no crtc')
})

await test('a hotplug event carries the card index supplied by the reader', () => {
  const events = parse_drm_events(hotplug_bytes(), 3)
  assert.equal(events[0].cardIndex, 3, 'the card index annotates the event')
})

await test('a mixed buffer returns hotplug, flip and vblank events in order', () => {
  const bytes = batch(
    hotplug_bytes(),
    event_bytes({ frame: 11, tvSec: 1, tvUsec: 2, crtc: 7 }),
    event_bytes({ type: DRM_EVENT_VBLANK, frame: 12, tvSec: 3, tvUsec: 4, crtc: 8 }),
  )
  const events = parse_drm_events(bytes)
  assert.deepEqual(events.map((event) => event.type), [DRM_EVENT_HOTPLUG, DRM_EVENT_FLIP_COMPLETE, DRM_EVENT_VBLANK])
  assert.equal(events[1].frame, 11, 'flip sequence')
  assert.equal(events[1].crtcId, 7, 'flip crtc')
  assert.equal(events[1].ust, 1000002, 'flip UST')
  assert.equal(events[2].frame, 12, 'vblank sequence')
  assert.equal(events[2].crtcId, 8, 'vblank crtc')
})

await test('a trailing partial event is ignored and complete events before it survive', () => {
  const complete = event_bytes({ frame: 21, crtc: 2 })
  const truncated = event_bytes({ frame: 22, crtc: 3 }).subarray(0, 20)
  const events = parse_drm_events(batch(complete, truncated))
  assert.equal(events.length, 1, 'only the complete event is returned')
  assert.equal(events[0].frame, 21, 'the complete event keeps its sequence')
})

await test('truncated headers, short lengths and oversized lengths yield no events', () => {
  assert.deepEqual(parse_drm_events(new Uint8Array(7)), [], 'no complete header')
  assert.deepEqual(parse_drm_events(event_bytes().subarray(0, 16)), [], 'truncated vblank')
  assert.deepEqual(parse_drm_events(event_bytes().subarray(0, 31)), [], 'one byte short')
  assert.deepEqual(parse_drm_events(event_bytes({ length: 16 })), [], 'short flip length')
  const oversized = event_bytes()
  new DataView(oversized.buffer).setUint32(4, 64, true)
  assert.deepEqual(parse_drm_events(oversized), [], 'length beyond the buffer')
})

await test('flip_crtc_id and drm_event_key route by card and CRTC', () => {
  const flip = parse_flip_event(event_bytes({ crtc: 201 }))
  const vblank = parse_drm_events(event_bytes({ type: DRM_EVENT_VBLANK, crtc: 202 }))[0]
  const hotplug = parse_drm_events(hotplug_bytes(), 2)[0]
  assert.equal(flip_crtc_id(flip), 201, 'flip crtc')
  assert.equal(flip_crtc_id(vblank), 202, 'vblank crtc')
  assert.equal(flip_crtc_id(hotplug), null, 'hotplug has no crtc')
  assert.equal(drm_event_key(flip, 1), 'crtc:1:201', 'flip key includes card and crtc')
  assert.equal(drm_event_key(hotplug), 'hotplug:2', 'hotplug key falls back to the card index')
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
