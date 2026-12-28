// wayland-frame — frame callbacks and wp_presentation ride the vblank clock.

import { test, assert } from 'test:runner'
import { create_state } from '../src/server/state.js'
import { create_frame_clock } from '../src/wayland/frames.js'
import { record_vblank } from '../src/backend/vblank.js'
import {
  PRESENTATION_CLOCK_MONOTONIC,
  PRESENTATION_FLAGS_VSYNC,
  presentation_record,
  refresh_nsec_of,
  split_time,
} from '../src/wayland/presentation.js'

const PERIOD_US = 8333
const NOW = 10000000
const TARGET = NOW + PERIOD_US

const recorder = () => {
  const calls = { frame_done: [], presentation_done: [] }
  const record = (name) => (...args) => {
    calls[name].push(args)
    return Promise.resolve(0)
  }
  return { calls, commands: { frame_done: record('frame_done'), presentation_done: record('presentation_done') } }
}

const setup = () => {
  const state = create_state({ width: 800, height: 600 })
  const display = { poll_timeout: () => 60000 }
  state.backend = { kms: { mode: { vrefresh: 120 } }, display, monoOffset: 0 }
  state.presentClock = { origin: 1000, ust: NOW, period: PERIOD_US, real: true }
  const { calls, commands } = recorder()
  let now = NOW
  const clock = create_frame_clock(state, commands, { now: () => now })
  return { state, display, calls, clock, at: (value) => (now = value) }
}

await test('a frame callback is delivered at the next vblank, not on the tick', async () => {
  const { calls, clock, at } = setup()
  clock.request(7, 11)
  clock.commit(7)
  assert.deepEqual(calls.frame_done, [], 'the tick that commits does not complete the callback')
  at(TARGET)
  await clock.present()
  assert.deepEqual(calls.frame_done, [[7, 11, 10008]], 'done carries the vblank timestamp in ms')
})

await test('a callback requested while idle still wakes the loop within one refresh', async () => {
  const { state, display, calls, clock, at } = setup()
  clock.request(7, 11)
  assert.equal(display.poll_timeout(null, NOW / 1000), 9, 'the loop wakes at the vblank, not on a timer')
  assert.ok(state.flushReadbacks !== undefined, 'the frame flush is installed')
  at(TARGET)
  await state.flushReadbacks(state)
  assert.deepEqual(calls.frame_done, [[7, 11, 10008]])
})

await test('a surface is completed once per refresh, however many callbacks it asked for', async () => {
  const { calls, clock, at } = setup()
  clock.request(7, 11)
  clock.commit(7)
  clock.request(7, 12)
  assert.deepEqual(calls.frame_done, [], 'nothing is completed on the tick that asks')
  at(TARGET)
  await clock.present()
  assert.deepEqual(calls.frame_done, [[7, 11, 10008], [7, 12, 10008]], 'one refresh, one timestamp')
  clock.request(7, 13)
  at(TARGET + PERIOD_US)
  await clock.present()
  assert.deepEqual(calls.frame_done[2], [7, 13, 10016], 'the next refresh serves the next callback')
})

await test('committing every refresh keeps a steady one-callback-per-refresh cadence', async () => {
  const { calls, clock, at } = setup()
  for (let frame = 0; frame < 4; frame++) {
    clock.request(7, 20 + frame)
    clock.commit(7)
    at(NOW + (frame + 1) * PERIOD_US)
    await clock.present()
  }
  const stamps = calls.frame_done.map(([, , ms]) => ms)
  assert.deepEqual(stamps, [10008, 10016, 10024, 10033], 'one callback per refresh, each a period apart')
})

await test('a flip re-anchor moves a waiting callback instead of firing it early', async () => {
  const { state, calls, clock, at } = setup()
  state.presentClock = { origin: 0, ust: NOW, period: PERIOD_US, real: false }
  clock.request(7, 11)
  clock.feedback(7, 501)
  clock.commit(7)
  at(TARGET - 1000)
  await clock.present()
  assert.deepEqual(calls.frame_done, [], 'nothing fires before the scheduled vblank')
  record_vblank(state, 5000, TARGET)
  at(TARGET)
  await clock.present()
  assert.deepEqual(calls.frame_done, [[7, 11, 10008]], 'the callback lands on the kernel vblank')
  assert.deepEqual(calls.presentation_done[0].slice(5, 7), [0, 5000], 'the sequence is the kernel frame counter')
  assert.equal(calls.presentation_done.length, 1, 'a re-anchor does not flush a second event')
})

await test('wp_presentation feedback is presented with the vblank and the real refresh', async () => {
  const { calls, clock, at } = setup()
  clock.feedback(7, 501)
  clock.commit(7)
  assert.deepEqual(calls.presentation_done, [], 'nothing is presented before the vblank')
  at(TARGET)
  await clock.present()
  assert.deepEqual(calls.presentation_done, [
    [501, 0, 10, 8333000, 8333333, 0, 1001, PRESENTATION_FLAGS_VSYNC],
  ])
})

await test('feedback waits for a commit instead of being presented for idle content', async () => {
  const { calls, clock, at } = setup()
  clock.feedback(7, 501)
  at(TARGET)
  await clock.present()
  assert.deepEqual(calls.presentation_done, [], 'no commit means no presented event')
  clock.commit(7)
  at(TARGET + PERIOD_US)
  await clock.present()
  assert.equal(calls.presentation_done.length, 1)
})

await test('forgetting a surface drops pending callbacks and feedback records', async () => {
  const { state, display, calls, clock, at } = setup()
  clock.request(7, 11)
  clock.feedback(7, 501)
  clock.commit(7)
  assert.ok(clock.records.has(7), 'the surface has a pending record')
  const record = clock.records.get(7)
  clock.forget(7)
  assert.equal(clock.records.has(7), false, 'the record is gone')
  assert.deepEqual(record.tokens, [], 'pending callbacks are released')
  assert.deepEqual(record.feedbacks, [], 'pending feedback records are released')
  assert.equal(clock.timeout(NOW / 1000), Infinity, 'no deadline remains for the loop')
  assert.equal(display.poll_timeout(null, NOW / 1000), 60000, 'the original timeout is restored')
  at(TARGET)
  await clock.present()
  assert.deepEqual(calls.frame_done, [], 'no callback fires after surface destruction')
  assert.deepEqual(calls.presentation_done, [], 'no feedback fires after surface destruction')
  assert.equal(state.flushReadbacks !== undefined, true)
})

await test('presentation time splits into seconds and nanoseconds', () => {
  const time = split_time(5 * 1000000000 + 250000000)
  assert.equal(time.tv_sec_hi, 0)
  assert.equal(time.tv_sec_lo, 5)
  assert.equal(time.tv_nsec, 250000000)
})

await test('the nominal refresh comes from the real mode', () => {
  const state = create_state({ width: 800, height: 600 })
  state.backend = { kms: { mode: { vrefresh: 120 } } }
  assert.equal(refresh_nsec_of(state), 8333333)
  const record = presentation_record(state, 4000000000, 7)
  assert.equal(record.refresh, 8333333)
  assert.equal(record.flags, PRESENTATION_FLAGS_VSYNC)
  assert.equal(PRESENTATION_CLOCK_MONOTONIC, 1)
})
