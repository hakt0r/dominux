// loop-latency — backpressured clients stay connected until the stall window,
// a partial reply is drained without copying newer output into it, queued
// presents wake the poll at their compose deadline, and a local unix roundtrip
// completes through waitAny.

import { assert, test } from 'test:runner'
import { unix } from 'rt:net'
import { FD, waitAny } from 'rt:os'
import { remove } from 'rt:io'
import { check_stalled, flush_client, flush_due, has_output, maybe_read } from '../src/server/loop/io.js'
import { present_wakeup } from '../src/server/present.js'
import { create_client } from '../src/server/connection.js'
import { create_state } from '../src/server/state.js'

const clock = () => (typeof performance === 'undefined' ? Date.now() : performance.now())
const timeout_error = () =>
  Object.assign(new Error('rt:net stream: operation timed out'), { name: 'TimeoutError', code: 'ETIMEDOUT' })

const client_of = (pending = 0) => ({
  id: 1,
  fd: 5,
  pending: new Uint8Array(pending),
  out: [],
  outFds: [],
  fds: [],
  stalledSince: 0,
  closed: false,
  socket: null,
})

const quiet_log = () => {
  const warnings = []
  return { warnings, log: { warn: (scope, message, extra) => warnings.push(extra) } }
}

await test('a send timeout keeps a backpressured client open with its remainder queued', async () => {
  const client = client_of(1024)
  client.pending.fill(7)
  const { warnings, log } = quiet_log()
  client.socket = {
    sendmsg: async () => {
      throw timeout_error()
    },
  }
  await flush_client({}, client, log)
  assert.equal(client.closed, false, 'a timed out write is backpressure, not a disconnect')
  assert.equal(client.pending.length, 1024, 'the unsent bytes stay queued')
  assert.ok(client.stalledSince > 0, 'the stall window starts')
  assert.equal(warnings.length, 0, 'no stall warning before the window')
  let sent = 0
  client.socket = { sendmsg: async (bytes) => ((sent += bytes.length), bytes.length) }
  await flush_client({}, client, log)
  assert.equal(client.pending.length, 0, 'a writable client drains its queue')
  assert.equal(sent, 1024)
  assert.equal(client.stalledSince, 0, 'progress clears the stall window')
})

await test('a hard send failure still closes the client', async () => {
  const client = client_of(128)
  client.socket = {
    sendmsg: async () => {
      throw new Error('EPIPE')
    },
  }
  await flush_client({}, client, quiet_log().log)
  assert.equal(client.closed, true, 'a broken socket closes')
})

await test('a partial reply is drained before newly queued output without copying it', async () => {
  const client = client_of(0)
  client.pending = Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8)
  client.out = [Uint8Array.of(9, 10, 11, 12)]
  const written = []
  let writes = 0, blocked = false
  client.socket = {
    sendmsg: async (bytes) => {
      if (blocked) return 0
      writes += 1
      if (writes === 1) {
        const slice = bytes.subarray(0, 4)
        written.push(...slice)
        blocked = true
        return slice.length
      }
      written.push(...bytes)
      return bytes.length
    },
  }
  await flush_client({}, client, quiet_log().log)
  assert.deepEqual([...written], [1, 2, 3, 4], 'the pending reply is sent first')
  assert.equal(client.pending.length, 4, 'the pending remainder stays queued')
  assert.equal(client.out.length, 1, 'newer output is left untouched for the next flush')
  blocked = false
  await flush_client({}, client, quiet_log().log)
  await flush_client({}, client, quiet_log().log)
  assert.deepEqual(written, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], 'stream order is preserved')
  assert.equal(client.out.length, 0)
})

await test('flush_due drains new output and ready backpressured clients, not unwritable ones', () => {
  const fresh = { ...client_of(4), out: [], outFds: [] }
  assert.equal(has_output(fresh), true)
  assert.equal(flush_due(fresh, false, 1), true, 'a client with new output is flushed once')
  assert.equal(flush_due(fresh, true, 1), false, 'a backpressured client without POLLOUT waits')
  assert.equal(flush_due(fresh, true, 1 | 4), true, 'POLLOUT wakes the backpressured client')
  assert.equal(flush_due(client_of(0), false, 0), false, 'an idle client needs no flush')
  const closed = { ...client_of(4), closed: true }
  assert.equal(flush_due(closed, true, 1), true, 'a closed client flush-sends its queued protocol reply')
  assert.equal(flush_due({ ...client_of(0), closed: true }, true, 1), false)
})

await test('a skipped backpressured client still expires after the stall window', async () => {
  const client = client_of(1024)
  client.stalledSince = Date.now()
  assert.equal(await check_stalled(client, quiet_log().log), false, 'a fresh stall stays open')
  client.stalledSince = Date.now() - 11000
  const closed = []
  assert.equal(await check_stalled(client, quiet_log().log, async (fd) => closed.push(fd)), true)
  assert.equal(client.closed, true, 'the stalled client is reaped even without a POLLOUT slice')
  assert.equal(client.pending.length, 0, 'its output is dropped')
})

await test('maybe_read releases the receive view and stops once the client is closed', async () => {
  const state = create_state({ width: 64, height: 64 })
  const client = create_client(state, 5, 'test')
  client.setupDone = true
  let released = 0
  const request = Uint8Array.of(43, 0, 1, 0)
  request.release = () => {
    released += 1
  }
  let reads = 0
  client.socket = {
    recvmsg: async () => {
      reads += 1
      return { data: request.slice(), fds: [] }
    },
  }
  client.closed = true
  const drained = await maybe_read(state, client)
  assert.equal(drained, 0, 'a closed client is not drained further')
  assert.equal(reads, 0)

  const other = create_client(state, 6, 'test')
  other.setupDone = true
  other.socket = {
    recvmsg: async () => ({ data: { length: 0, release: () => (released += 1) }, fds: [] }),
  }
  assert.equal(await maybe_read(state, other), 0)
  assert.equal(released, 1, 'an empty receive releases its arena view')
})

await test('a queued present bounds the server poll timeout at its compose deadline', () => {
  const now = 100000
  const state = {
    backend: { kms: { mode: { vrefresh: 60 } } },
    presents: [{ ust: now * 1000 + 100000, task: () => null }],
  }
  const wait = present_wakeup(state, now)
  assert.equal(wait, 83, 'the poll wakes a panel period before the target vblank')
  assert.equal(present_wakeup({ backend: {}, presents: [] }, now), Infinity, 'an empty queue sleeps')
  const due = { backend: { kms: { mode: { vrefresh: 60 } } }, presents: [{ ust: now * 1000 }] }
  assert.equal(present_wakeup(due, now), 0, 'a present inside its lead window wakes immediately')
})

await test('a local unix request and reply completes through waitAny with low latency', async () => {
  const path = `/tmp/dominux-loop-latency-${Date.now()}-${Math.floor(Math.random() * 1000)}.sock`
  const listener = await unix.listen({ path }, { backlog: 4 })
  const client = await unix.connect({ path })
  const server = await listener.accept({ timeout: 1000 })
  const watch = [{ fd: 0, events: FD.READABLE | FD.HANGUP | FD.ERROR }]
  const ready = async (fd) => {
    watch[0].fd = fd
    const woken = await waitAny(watch, { timeout: 1000 })
    assert.ok(Array.isArray(woken) && woken.length > 0, 'the descriptor became ready')
    return woken
  }
  try {
    const rounds = 40
    let elapsed = 0
    for (let index = 0; index < rounds; index++) {
      const started = clock()
      await client.sendmsg(Uint8Array.of(1, 2, 3, 4), [], { timeout: 1000 })
      await ready(server.fd)
      const request = await server.recvmsg({ timeout: 0 })
      assert.ok(request !== null, 'the server received the request without blocking')
      await server.sendmsg(request.data, [], { timeout: 1000 })
      request.data?.release?.()
      await ready(client.fd)
      const reply = await client.recvmsg({ timeout: 0 })
      assert.ok(reply !== null, 'the client received the reply without blocking')
      reply.data?.release?.()
      elapsed += clock() - started
    }
    const average = elapsed / rounds
    assert.ok(average < 20, `the event-driven roundtrip stays sub-tick, avg ${average.toFixed(2)}ms`)
  } finally {
    await server.close().catch(() => null)
    await client.close().catch(() => null)
    await listener.close().catch(() => null)
    await remove(path).catch(() => null)
  }
})
