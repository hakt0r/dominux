// loop — the per-tick guard swallows and rate-limits backend failures, and the
// poll bookkeeping reuses its entries instead of allocating per tick.

import { test, assert } from 'test:runner'
import {
  flush_client,
  tick_error_reporter,
  fill_entries,
  clear_entries,
  woken_of,
} from '../src/server/loop.js'

const POLLIN = 1
const POLLOUT = 4

const collect = () => {
  const messages = []
  const log = { error: (scope, message, extra) => messages.push(extra.message) }
  return { messages, log }
}

await test('a repeated tick failure is logged once and does not throw', () => {
  const { messages, log } = collect()
  const report = tick_error_reporter(log)
  report(new Error('boom'))
  report(new Error('boom'))
  report(new Error('other'))
  assert.deepEqual(messages, ['boom', 'other'], 'each distinct failure is logged once')
})

const client_of = (fd, pending = 0) => ({
  id: fd, fd, pending: new Uint8Array(pending), out: [], outFds: [], stalledSince: 0, closed: false,
})
const display_fds = [{ fd: 7, kind: 'drm' }]
const wayland = { fd: 8 }

const scene = () => {
  const listeners = [{ fd: 3 }]
  const state = { clients: [client_of(5), client_of(6, 1)] }
  const display = { poll_fds: display_fds }
  return { listeners, state, display }
}

await test('poll entries are rewritten in place, not reallocated per tick', () => {
  const entries = []
  const { listeners, state, display } = scene()
  const count = fill_entries(entries, listeners, state, display, wayland)
  assert.equal(count, 5, 'one listener, two clients, one display fd, one wayland fd')
  const pooled = entries.slice()
  state.clients[1].pending = new Uint8Array(0)
  assert.equal(fill_entries(entries, listeners, state, display, wayland), count)
  for (let index = 0; index < count; index++) {
    assert.equal(entries[index], pooled[index], `entry ${index} is reused`)
  }
  assert.equal(entries[2].events, POLLIN, 'a drained client stops asking for POLLOUT')
})

await test('a shrinking descriptor set releases its stale keys', () => {
  const entries = []
  const { listeners, state, display } = scene()
  const first = fill_entries(entries, listeners, state, display, null)
  assert.equal(first, 4)
  state.clients = [client_of(5)]
  const second = fill_entries(entries, listeners, state, display, null)
  clear_entries(entries, second)
  assert.equal(second, 3)
  assert.equal(entries[3].key, null, 'the departed client is not retained')
})

await test('only woken descriptors are named for the slow-tick log', () => {
  const entries = []
  const { listeners, state, display } = scene()
  const count = fill_entries(entries, listeners, state, display, null)
  const ready = new Map([[listeners[0], 0], [state.clients[0], POLLIN], [display_fds[0], 0]])
  assert.deepEqual(woken_of(entries, count, ready), [['client', POLLIN]])
})

const BUDGET = 1024 * 1024
const CHUNK = 65536

const quiet_log = () => {
  const warnings = []
  return { warnings, log: { warn: (scope, message, extra) => warnings.push(extra) } }
}

const sending_shim = (written) => ({
  write_bytes: async () => {},
  send: async (fd, buffer, count) => written(count),
  send_fds: async () => 0,
  close: async () => {},
  alloc: async () => 0,
})

const flush = (client, shim, log, until) => flush_client({}, shim, client, new Uint8Array(CHUNK), log, until)

await test('a large reply is flushed in bounded slices instead of one tick', async () => {
  const client = client_of(5, 4 * BUDGET)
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

await test('a spent tick budget still lets each client send one slice', async () => {
  const client = client_of(5, 4 * BUDGET)
  const { log } = quiet_log()
  let writes = 0
  const shim = sending_shim((count) => {
    writes += 1
    return count
  })
  await flush(client, shim, log, Date.now() - 1)
  assert.equal(writes, 1, 'one 64 KiB slice keeps every client moving')
  assert.equal(4 * BUDGET - client.pending.length, CHUNK, 'the rest waits for the next POLLOUT')
  assert.equal(client.closed, false, 'a client that is merely behind is not a stalled one')
})

await test('a client that accepts no bytes past the stall window is closed', async () => {
  const client = client_of(5, 1024)
  client.stalledSince = Date.now() - 11000
  const { warnings, log } = quiet_log()
  await flush(client, sending_shim(() => 0), log)
  assert.equal(client.closed, true, 'the stalled client is reaped')
  assert.equal(client.pending.length, 0, 'its output is dropped')
  assert.equal(warnings.length, 1, 'the stall is logged once')
})

await test('a client with no output leaves the stall timer clear', async () => {
  const client = client_of(5)
  client.stalledSince = 1
  const { log } = quiet_log()
  await flush(client, sending_shim((count) => count), log)
  assert.equal(client.stalledSince, 0)
})
