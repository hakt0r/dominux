// present pipeline — per-client latency metrics and the server trace ring.

import { assert, test } from 'test:runner'
import { create_present_metrics } from '../src/inspect/present-metrics.js'
import { clear_traces, recent_traces, trace } from '../src/server/trace.js'
import { create_server_metrics } from '../src/inspect/server-metrics.js'
import { report_present } from '../src/server/present/latency.js'
import { format_inspect } from '../tools/cli/inspect.js'

const clock = () => (typeof performance === 'undefined' ? Date.now() : performance.now())

await test('present metrics aggregate latency stages and split late causes per client', () => {
  const metrics = create_present_metrics({ now: () => 1000, recentLimit: 2 })
  metrics.push({
    at: 1000,
    client: 7,
    window: 9,
    mode: 'flip',
    sampled: true,
    totalMs: 3,
    queueMs: 0.5,
    fenceMs: 0.4,
    paintMs: 0.6,
    composeMs: 1,
    completeMs: 0.5,
  })
  metrics.push({
    at: 1010,
    client: 7,
    window: 9,
    mode: 'copy',
    totalMs: 5,
    queueMs: 1,
    fenceMs: 0,
    paintMs: 4,
    composeMs: 0,
    completeMs: 1,
    lateMs: 2,
    slipped: 1,
    lateCause: 'compose',
  })
  metrics.push({ at: 1020, client: 8, window: 10, mode: 'flip', outcome: 'expired', totalMs: 10 })
  metrics.push({
    at: 1035,
    client: 8,
    window: 10,
    mode: 'flip',
    totalMs: 4,
    queueMs: 0.2,
    fenceMs: 3,
    paintMs: 0.3,
    composeMs: 0.2,
    completeMs: 0.3,
    lateMs: 1,
    slipped: 1,
    lateCause: 'fence',
  })
  const snapshot = metrics.build(1040)
  assert.equal(snapshot.count, 4)
  assert.equal(snapshot.windowCount, 4)
  assert.equal(snapshot.modes.sampled, 2)
  assert.equal(snapshot.modes.copy, 1)
  assert.equal(snapshot.expired, 1)
  assert.equal(snapshot.late, 2)
  assert.equal(snapshot.lateFence, 1)
  assert.equal(snapshot.lateServer, 1)
  assert.equal(snapshot.slipped, 2)
  assert.equal(snapshot.clients[0].id, '7')
  assert.equal(snapshot.clients[0].count, 2)
  assert.equal(snapshot.clients[0].flip, 1)
  assert.equal(snapshot.clients[0].copy, 1)
  assert.equal(snapshot.clients[0].late, 1)
  assert.equal(snapshot.clients[0].lateServer, 1)
  assert.equal(snapshot.clients[0].lateFence, 0)
  assert.equal(snapshot.clients[1].lateFence, 1)
  assert.equal(snapshot.latency.total.avgMs, 5.5)
  assert.equal(snapshot.latency.compose.avgMs, 0.3)
  assert.equal(snapshot.latency.fence.avgMs, 0.85)
  assert.equal(snapshot.clients[1].latency.fence.avgMs, 1.5)
  assert.equal(snapshot.recent.length, 2)
  assert.equal(snapshot.recent[0].outcome, 'expired')
  assert.equal(snapshot.recent[0].ageMs, 20)
  assert.equal(snapshot.recent[1].lateCause, 'fence')
  metrics.reset()
  const reset = metrics.build(2000)
  assert.equal(reset.windowCount, 0)
  assert.equal(reset.late, 2)
  assert.equal(reset.windowLate, 0)
  assert.equal(reset.lateFence, 1)
  assert.equal(reset.windowLateFence, 0)
  assert.equal(reset.lateServer, 1)
  assert.equal(reset.windowLateServer, 0)
  assert.equal(reset.slipped, 2)
  assert.equal(reset.windowSlipped, 0)
  assert.equal(reset.clients.find((entry) => entry.id === '7').windowCount, 0)
})

await test('report_present separates queue, fence, paint, compose and flip completion in metrics and trace', () => {
  clear_traces()
  const at = Math.round(clock())
  const samples = []
  const state = { metrics: { present: (sample) => samples.push(sample) } }
  const record = {
    client: 7,
    window: 9,
    serial: 3,
    receivedAt: at - 20,
    startedAt: at - 12,
    readyAt: at - 5,
    paintedAt: at - 4,
    composedAt: at - 3,
    scheduledMsc: 100,
    scheduledUst: 1000000,
    targetLeadMs: 3,
  }
  report_present(state, record, { mode: 'flip', outcome: 'frame', msc: 101, ust: 1001000 })
  report_present(state, record, { mode: 'flip', outcome: 'frame', msc: 102, ust: 1020000 })
  assert.equal(samples.length, 1, 'a record reports once')
  const sample = samples[0]
  assert.equal(sample.queueMs, 8)
  assert.equal(sample.fenceMs, 7)
  assert.equal(sample.paintMs, 1)
  assert.equal(sample.composeMs, 1)
  assert.equal(sample.lateMs, 1)
  assert.equal(sample.slipped, 1)
  assert.equal(sample.lateCause, 'fence')
  const entry = recent_traces(5, 'present').at(-1)
  assert.equal(entry.queue, 8)
  assert.equal(entry.fence, 7)
  assert.equal(entry.paint, 1)
  assert.equal(entry.compose, 1)
  assert.equal(entry.slip, 1)
  assert.equal(entry.cause, 'fence')
  clear_traces()
})

await test('trace ring keeps the newest events across its wrap and filters by category', () => {
  clear_traces()
  trace('alpha', { n: 1 })
  trace('beta', () => ({ n: 2 }))
  trace('alpha', { n: 3 })
  assert.deepEqual(recent_traces(2).map((entry) => entry.n), [2, 3])
  assert.deepEqual(recent_traces(10, 'alpha').map((entry) => entry.n), [1, 3])
  for (let index = 0; index < 600; index++) trace('wrap', { index })
  const wrapped = recent_traces(3)
  assert.deepEqual(wrapped.map((entry) => entry.index), [597, 598, 599])
  assert.equal(wrapped[0].cat, 'wrap')
  assert.equal(recent_traces(600).length, 512)
  assert.deepEqual(recent_traces(5, 'alpha'), [])
  clear_traces()
})

await test('server metrics carry present latency and trace events into the snapshot and summary', async () => {
  clear_traces()
  trace('present', { client: 3, mode: 'flip', ms: 2.5 })
  let at = 1000
  const written = []
  const metrics = create_server_metrics({
    base: '/tmp/unused',
    pid: 5,
    display: 1,
    version: '0.12.9',
    intervalMs: 1000,
    now: () => at,
    write: async (base, name, record) => {
      written.push(record)
      return true
    },
  })
  metrics.present({
    at: 1000,
    client: 3,
    window: 4,
    mode: 'flip',
    sampled: true,
    totalMs: 3,
    queueMs: 1,
    fenceMs: 0.4,
    paintMs: 0.8,
    composeMs: 0,
    completeMs: 0.8,
  })
  at = 2000
  await metrics.flush(at)
  const snapshot = written[written.length - 1]
  assert.equal(snapshot.present.count, 1)
  assert.equal(snapshot.present.clients[0].id, '3')
  assert.equal(snapshot.present.latency.fence.avgMs, 0.4)
  assert.equal(snapshot.present.latency.queue.avgMs, 1)
  assert.equal(snapshot.trace.at(-1).cat, 'present')
  const formatted = format_inspect([snapshot], { at: 2000, trace: 10, category: 'present' })
  assert.ok(formatted.text.includes('present 1'))
  assert.ok(formatted.text.includes('latency avg'))
  assert.ok(formatted.text.includes('fence 0.4'))
  assert.ok(formatted.text.includes('trace 10 from'))
  assert.ok(formatted.text.includes('present client=3'))
  clear_traces()
})
