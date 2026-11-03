// loop — the per-tick guard swallows and rate-limits backend failures.

import { test, assert } from 'test:runner'
import { flush_client, guard_tick, tick_error_reporter } from '../src/server/loop.js'

const collect = () => {
  const messages = []
  const log = { error: (scope, message, extra) => messages.push(extra.message) }
  return { messages, log }
}

await test('a failing tick call is logged once and does not throw', async () => {
  const { messages, log } = collect()
  const report = tick_error_reporter(log)
  await guard_tick(report, () => { throw new Error('boom') })
  await guard_tick(report, () => { throw new Error('boom') })
  await guard_tick(report, () => { throw new Error('other') })
  assert.deepEqual(messages, ['boom', 'other'], 'each distinct failure is logged once')
})

await test('a resolving tick call passes through without logging', async () => {
  const { messages, log } = collect()
  const report = tick_error_reporter(log)
  assert.equal(await guard_tick(report, () => 42), 42, 'the result flows through')
  assert.deepEqual(messages, [], 'no error is logged')
})

const BUDGET = 1024 * 1024
const CHUNK = 65536

const quiet_log = () => {
  const warnings = []
  return { warnings, log: { warn: (scope, message, extra) => warnings.push(extra) } }
}

const client_of = (pending) => ({ id: 1, fd: 5, pending, out: [], outFds: [], stalledSince: 0, closed: false })

const sending_shim = (written) => ({
  write_bytes: async () => {},
  send: async (fd, buffer, count) => written(count),
  send_fds: async () => 0,
  close: async () => {},
  alloc: async () => 0,
})

const flush = (client, shim, log) => flush_client({}, shim, client, new Uint8Array(CHUNK), log)

await test('a large reply is flushed in bounded slices instead of one tick', async () => {
  const client = client_of(new Uint8Array(4 * BUDGET))
  const { log } = quiet_log()
  await flush(client, sending_shim((count) => count), log)
  assert.equal(4 * BUDGET - client.pending.length, BUDGET, 'one tick sends at most one budget')
  assert.ok(client.pending.length > 0, 'the remainder waits for the next POLLOUT')
  let calls = 0
  while (client.pending.length > 0 && calls < 10) {
    await flush(client, sending_shim((count) => count), log)
    calls += 1
  }
  assert.equal(client.pending.length, 0, 'the reply still drains across ticks')
  assert.equal(client.closed, false, 'a reading client is never reaped')
})

await test('a client that accepts no bytes past the stall window is closed', async () => {
  const client = client_of(new Uint8Array(1024))
  client.stalledSince = Date.now() - 11000
  const { warnings, log } = quiet_log()
  await flush(client, sending_shim(() => 0), log)
  assert.equal(client.closed, true, 'the stalled client is reaped')
  assert.equal(client.pending.length, 0, 'its output is dropped')
  assert.equal(warnings.length, 1, 'the stall is logged once')
})

await test('a client with no output leaves the stall timer clear', async () => {
  const client = client_of(new Uint8Array(0))
  client.stalledSince = 1
  const { log } = quiet_log()
  await flush(client, sending_shim((count) => count), log)
  assert.equal(client.stalledSince, 0)
})
