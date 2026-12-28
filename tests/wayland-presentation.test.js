// wayland-presentation — per-output refresh, sync_output/discarded, superseded
// feedback and deferred dmabuf release at presentation.

import { assert, test } from 'test:runner'
import { create_state } from '../src/server/state.js'
import { create_frame_clock } from '../src/wayland/frames.js'
import {
  discard_presentation,
  presentation_record,
  refresh_nsec_for_output,
  send_presentation,
  surface_outputs,
  sync_outputs,
} from '../src/wayland/presentation.js'

const PERIOD_US = 16667
const NOW = 10000000
const TARGET = NOW + PERIOD_US

const head = (over = {}) => ({
  name: 'eDP-1',
  outputId: 1,
  active: true,
  primary: false,
  x: 0,
  y: 0,
  width: 1920,
  height: 1080,
  mmWidth: 300,
  mmHeight: 190,
  mode: { hdisplay: 1920, vdisplay: 1080, vrefresh: 60 },
  ...over,
})

const state_of = ({ outputs = new Set([0]) } = {}) => {
  const state = create_state({ width: 3840, height: 2160 })
  state.backend = {
    heads: [
      head({ primary: true, name: 'eDP-1', outputId: 0, mode: { hdisplay: 1920, vdisplay: 1080, vrefresh: 60 } }),
      head({ name: 'DP-1', outputId: 2, x: 1920, mode: { hdisplay: 1920, vdisplay: 1080, vrefresh: 120 } }),
    ],
    kms: { mode: { vrefresh: 60 } },
    display: { poll_timeout: () => 60000 },
    monoOffset: 0,
  }
  state.presentClock = { origin: 1000, ust: NOW, period: PERIOD_US, real: true }
  state.waylandSurfaces = new Map([[7, { id: 7, outputs }]])
  return state
}

const recorder = () => {
  const calls = []
  const record = (name) => async (...args) => {
    calls.push([name, ...args])
    return 0
  }
  return {
    calls,
    host: {
      frame_done: record('frame_done'),
      release_buffer: record('release_buffer'),
      presentation_done: record('presentation_done'),
      presentation_discarded: record('presentation_discarded'),
      presentation_sync_output: record('presentation_sync_output'),
    },
  }
}

await test('per-output refresh comes from the head mode, not one global clock', () => {
  const state = state_of()
  assert.equal(refresh_nsec_for_output(state, 0), 16666667)
  assert.equal(refresh_nsec_for_output(state, 2), 8333333)
  assert.equal(presentation_record(state, 4000000000, 7, { outputId: 2 }).refresh, 8333333)
  assert.equal(presentation_record(state, 4000000000, 7, 0).refresh, 16666667)
  assert.equal(presentation_record(state, 4000000000, 7).refresh, 16666667)
})

await test('presentation feedback syncs every entered output before presented', async () => {
  const state = state_of({ outputs: new Set([0, 2]) })
  assert.deepEqual(surface_outputs(state, 7), [0, 2])
  const { calls, host } = recorder()
  const record = presentation_record(state, 4000000000, 7, { outputId: 0 })
  await send_presentation(host, 501, record, [0, 2])
  assert.deepEqual(calls, [
    ['presentation_sync_output', 501, 0],
    ['presentation_sync_output', 501, 2],
    ['presentation_done', 501, 0, 4, 0, 16666667, 0, 7, 1],
  ])
})

await test('discarding a feedback still syncs its outputs first', async () => {
  const { calls, host } = recorder()
  await discard_presentation(host, 502, [0, 2])
  assert.deepEqual(calls, [
    ['presentation_sync_output', 502, 0],
    ['presentation_sync_output', 502, 2],
    ['presentation_discarded', 502],
  ])
  const missing = await sync_outputs({}, 1, [0])
  assert.equal(missing, null)
})

await test('a superseded commit discards the old feedback and presents only the latest', async () => {
  const state = state_of()
  const { calls, host } = recorder()
  let now = NOW
  const clock = create_frame_clock(state, host, { now: () => now })
  clock.feedback(7, 601)
  clock.commit(7)
  clock.feedback(7, 602)
  clock.commit(7)
  assert.equal(
    calls.some(([name, id]) => name === 'presentation_discarded' && id === 601),
    true,
    'the superseded frame was discarded',
  )
  assert.equal(calls.some(([name, id]) => name === 'presentation_discarded' && id === 602), false)
  now = TARGET
  await clock.present()
  assert.deepEqual(calls.filter(([name]) => name === 'presentation_done').map(([, id]) => id), [602])
})

await test('deferred dmabuf release waits for presentation and releases superseded frames early', async () => {
  const state = state_of()
  const { calls, host } = recorder()
  let now = NOW
  const clock = create_frame_clock(state, host, { now: () => now })
  clock.commit(7, 42)
  assert.deepEqual(calls, [], 'commit does not release a buffer before the flip')
  clock.commit(7, 43)
  assert.deepEqual(calls, [['release_buffer', 42]], 'the superseded buffer is released immediately')
  now = TARGET
  await clock.present()
  assert.deepEqual(calls.filter(([name]) => name === 'release_buffer'), [['release_buffer', 42], [
    'release_buffer',
    43,
  ]])
})

await test('forgetting a surface discards active feedback and releases its pending buffer', async () => {
  const state = state_of()
  const { calls, host } = recorder()
  let now = NOW
  const clock = create_frame_clock(state, host, { now: () => now })
  clock.feedback(7, 701)
  clock.commit(7, 55)
  clock.forget(7)
  assert.equal(calls.some(([name]) => name === 'presentation_discarded'), true)
  assert.equal(calls.some(([name, id]) => name === 'release_buffer' && id === 55), true)
  now = TARGET
  await clock.present()
  assert.equal(calls.some(([name]) => name === 'presentation_done'), false)
})
