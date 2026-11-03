// loop-phases — a present that is due this tick is composed this tick, and a
// readback still waits for the frame the composer builds before it is flushed.

import { test, assert } from 'test:runner'
import { build_phases, PHASE } from '../src/server/loop.js'

const quiet_state = (calls, readbacks = []) => ({
  pendingReadbacks: readbacks,
  input: { keyboard: { repeatEnabled: false }, repeatTimers: new Map(), keysDown: new Set() },
  flushReadbacks: () => {
    calls.push('pump')
    return null
  },
})

const fake_display = (calls) => ({
  drain: () => calls.push('drain'),
  present: () => calls.push('present'),
})

const run = (phases) => {
  for (const phase of phases) phase.run()
}

const slots_of = (phases) => phases.map((phase) => phase.slot)

await test('a due present is pumped before the compositor runs', () => {
  const calls = []
  const phases = build_phases(quiet_state(calls), fake_display(calls), null)
  run(phases)
  assert.equal(calls.includes('pump'), true, 'the pump ran')
  assert.ok(calls.indexOf('pump') < calls.indexOf('present'), 'presents became damage before composition')
  assert.equal(calls.filter((call) => call === 'pump').length, 1, 'the tick pumps once, not twice')
})

await test('a pending readback keeps the pump after composition', () => {
  const calls = []
  const phases = build_phases(quiet_state(calls, [{ drawable: 1 }]), fake_display(calls), null)
  run(phases)
  assert.ok(calls.indexOf('present') < calls.indexOf('pump'), 'the readback sees this tick\'s composed frame')
  assert.equal(calls.filter((call) => call === 'pump').length, 1, 'one flush either way')
})

await test('the phase order is pump, present, readback', () => {
  const calls = []
  const slots = slots_of(build_phases(quiet_state(calls), fake_display(calls), null))
  assert.ok(slots.indexOf(PHASE.pump) < slots.indexOf(PHASE.present), 'pump precedes present')
  assert.ok(slots.indexOf(PHASE.present) < slots.indexOf(PHASE.readback), 'readback follows present')
})
