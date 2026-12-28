// vblank — the Present clock must derive MSC and UST from real flip timestamps.

import { assert, test } from 'test:runner'
import {
  align_msc,
  current_msc,
  period_of,
  record_vblank,
  refresh_of,
  refresh_of_mode,
  vblank_ust,
} from '../src/backend/vblank.js'

const mode_120 = { clock: 652260, htotal: 2980, vtotal: 1824, vrefresh: 120 }
const state_with = (mode) => ({ backend: { kms: { mode } } })

const anchored = (origin, ust, period = 8333) => ({
  ...state_with(mode_120),
  presentClock: { origin, ust, period, real: true },
})

await test('the kernel vrefresh is the panel refresh', () => {
  assert.equal(refresh_of_mode(mode_120), 120, 'vrefresh wins')
  assert.equal(refresh_of(state_with(mode_120)), 120, 'backend.kms.mode is read')
  assert.equal(
    Math.round(refresh_of(state_with({ vrefresh: 0, clock: 652260, htotal: 2980, vtotal: 1824 }))),
    120,
    'timing reconstruction agrees',
  )
  assert.equal(refresh_of(state_with(undefined)), 60, 'a missing mode falls back to 60 Hz')
})

await test('the frame period follows the refresh', () => {
  assert.equal(period_of(state_with(mode_120)), 8333, '120 Hz is 8333 us')
  assert.equal(period_of(state_with({ vrefresh: 60 })), 16667, '60 Hz is 16667 us')
})

await test('a real flip anchors both MSC and UST', () => {
  const state = state_with(mode_120)
  state.presentClock = { origin: 0, ust: 1000000, period: 8333, real: false }
  assert.equal(current_msc(state, 1000000), 0, 'the anchor is MSC 0')
  assert.equal(current_msc(state, 1000000 + 8333), 1, 'one period is one MSC')
  assert.equal(current_msc(state, 1000000 + 8333 * 10 + 100), 10, 'partial periods round down')
  assert.equal(vblank_ust(state, 5), 1000000 + 5 * 8333, 'UST runs forward from the anchor')
})

await test('record_vblank moves the clock into the kernel frame domain', () => {
  const state = state_with(mode_120)
  record_vblank(state, 5000, 7000000)
  assert.equal(current_msc(state, 7000000), 5000, 'the flip frame is the MSC')
  assert.equal(current_msc(state, 7000000 + 8333), 5001, 'later time advances the MSC')
  assert.equal(vblank_ust(state, 5002), 7000000 + 2 * 8333, 'UST extrapolates from the flip')
})

await test('an invalid flip timestamp leaves the clock alone', () => {
  const state = state_with(mode_120)
  record_vblank(state, 0, 7000000)
  record_vblank(state, 5000, 0)
  assert.equal(state.presentClock, undefined, 'no anchor is stored')
})

await test('MSC alignment honours divisor and remainder', () => {
  assert.equal(align_msc(10, 0, 0), 10, 'no divisor is a pass-through')
  assert.equal(align_msc(10, 1, 0), 10, 'a divisor of one is a pass-through')
  assert.equal(align_msc(10, 2, 0), 10, 'already aligned stays')
  assert.equal(align_msc(11, 2, 0), 12, 'rounds up to the next vblank')
  assert.equal(align_msc(10, 3, 1), 10, 'remainder shifts the phase')
  assert.equal(align_msc(11, 3, 1), 13, 'phase-aware rounding')
})

await test('a real anchor is preferred over a synthetic one', () => {
  const state = anchored(900, 5000000)
  assert.equal(state.presentClock.real, true, 'the test clock is real')
  assert.equal(current_msc(state, 5000000), 900, 'the real origin is used')
  record_vblank(state, 1200, 7500000)
  assert.equal(current_msc(state, 7500000), 1200, 'a later flip re-anchors')
})
