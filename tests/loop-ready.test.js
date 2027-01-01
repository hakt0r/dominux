// loop-ready — the server main loop waits through the jsrex reactor instead of
// blocking poll(2), keeps descriptor readiness and fd passing intact, and the
// present/bar paths never sleep on a fence.

import { assert, test } from 'test:runner'
import { readFile } from 'rt:io'
import { accept_all, close_fds, flush_client, maybe_read } from '../src/server/loop/io.js'
import { wait_entries } from '../src/server/loop.js'
import { create_client } from '../src/server/connection.js'
import { create_state } from '../src/server/state.js'

const source = async (path) => readFile(new URL(path, import.meta.url).pathname, { encoding: 'utf8' })
const the_error = (error) => error

await test('wait_entries passes raw fds and events to the reactor wait and maps readiness back', async () => {
  const listener = { fd: 3, name: 'listener' }
  const client = { fd: 5, pending: new Uint8Array(1), id: 2 }
  const display = { fd: 7, kind: 'drm' }
  const entries = [
    { fd: listener.fd, events: 1, key: listener, label: 'listen' },
    { fd: client.fd, events: 1 | 4, key: client, label: 'client' },
    { fd: -1, events: 1, key: 'gone', label: 'gone' },
    { fd: display.fd, events: 1, key: display, label: 'display' },
  ]
  const calls = []
  const signal = new AbortController().signal
  const wait = async (fds, options) => {
    calls.push({ fds, options })
    return [{ fd: 5, events: 1 }, { fd: 7, events: 1 | 16 }]
  }
  const ready = await wait_entries(wait, entries, entries.length, 42, signal)
  assert.deepEqual(calls, [{
    fds: [{ fd: 3, events: 1 }, { fd: 5, events: 5 }, { fd: 7, events: 1 }],
    options: { timeout: 42, signal },
  }])
  assert.equal(ready.get(client), 1)
  assert.equal(ready.get(display), 17)
  assert.equal(ready.has(listener), false)
})

await test('wait_entries tolerates an aborted or failed reactor wait', async () => {
  const entries = [{ fd: 3, events: 1, key: 'listener', label: 'listen' }]
  const abort = Object.assign(new Error('cancelled'), { name: 'AbortError' })
  const ready = await wait_entries(async () => { throw abort }, entries, 1, 10, undefined)
  assert.equal(ready.size, 0)
  const failed = await wait_entries(async () => new Error('poll failed'), entries, 1, 10, undefined)
  assert.equal(failed.size, 0)
})

await test('accept_all accepts non-blocking connections, tags sockets and wires TCP peer addresses', async () => {
  const state = create_state({ width: 64, height: 64 })
  const accepted = []
  const sockets = [
    {
      fd: 11,
      closed: 0,
      setNoDelay(value) { this.nodelay = value },
      async close() { this.closed += 1; return null },
    },
    null,
  ]
  const listener = {
    fd: 3,
    transport: 'tcp',
    listener: {
      async accept(options) {
        assert.equal(options.timeout, 0)
        return sockets.shift()
      },
    },
  }
  const log = { debug: () => {}, warn: () => {} }
  const count = await accept_all(state, listener, log, {
    peer_address: async (fd) => {
      accepted.push(fd)
      return '127.0.0.1'
    },
  })
  assert.equal(count, 1)
  assert.deepEqual(accepted, [11])
  assert.equal(state.clients.length, 1)
  assert.equal(state.clients[0].socket.fd, 11)
  assert.equal(state.clients[0].address, '127.0.0.1')
  assert.equal(state.clients[0].transport, 'tcp')
})

await test('maybe_read drains non-blocking recvmsg payloads and preserves passed fds', async () => {
  const state = create_state({ width: 64, height: 64 })
  const client = create_client(state, 5, 'test')
  client.setupDone = true
  const request = Uint8Array.of(43, 0, 1, 0)
  const messages = [
    { data: request.slice(), fds: [21] },
    null,
  ]
  client.socket = {
    async recvmsg(options) {
      assert.equal(options.timeout, 0)
      return messages.shift()
    },
  }
  const drained = await maybe_read(state, client)
  assert.equal(drained, 4)
  assert.deepEqual(client.fds, [21])
})

await test('maybe_read reports EOF on a hung-up socket and no data without one', async () => {
  const state = create_state({ width: 64, height: 64 })
  const client = create_client(state, 5, 'test')
  client.socket = { recvmsg: async () => null }
  assert.equal(await maybe_read(state, client, 16), 0)
  assert.equal(await maybe_read(state, client, 1), -1)
})

await test('flush_client sends queued bytes and descriptors through the stream socket', async () => {
  const state = create_state({ width: 64, height: 64 })
  const client = create_client(state, 5, 'test')
  const sent = []
  const closed = []
  client.out = [Uint8Array.of(1, 2, 3, 4)]
  client.outFds = [33]
  client.socket = {
    async sendmsg(bytes, fds, options) {
      sent.push({ bytes: [...bytes], fds: [...fds], timeout: options.timeout })
      return bytes.length
    },
  }
  await flush_client(state, client, { debug: () => {}, warn: () => {} }, Infinity, async (fd) => closed.push(fd))
  assert.deepEqual(sent, [{ bytes: [1, 2, 3, 4], fds: [33], timeout: 100 }])
  assert.deepEqual(closed, [33])
  assert.equal(client.pending.length, 0)
  assert.equal(client.closed, false)
})

await test('close_fds closes every non-negative raw descriptor', async () => {
  const closed = []
  await close_fds([7, -1, 9], async (fd) => closed.push(fd))
  assert.deepEqual(closed, [7, 9])
})

await test('the server loop uses the reactor wait and carries no blocking poll or shim transport', async () => {
  const serve = await source('../src/server/loop/serve.js')
  const io = await source('../src/server/loop/io.js')
  const poll = await source('../src/server/loop/poll.js')
  const listen = await source('../src/server/listen.js')
  const listeners = await source('../src/server/loop/listeners.js')
  assert.ok(serve.includes("from 'rt:os'") && serve.includes('waitAny'), 'serve waits through waitAny')
  assert.ok(serve.includes('onSignal') && serve.includes('effect('), 'signals wake and stop the wait')
  for (const [name, text] of [['serve', serve], ['io', io], ['poll', poll], ['listen', listen], ['listeners', listeners]]) {
    assert.ok(!text.includes('shim.poll'), `${name} does not call shim.poll`)
    assert.ok(!text.includes('shim.accept'), `${name} does not call shim.accept`)
    assert.ok(!text.includes('recv_fds'), `${name} does not call shim recv_fds`)
    assert.ok(!text.includes('send_fds'), `${name} does not call shim send_fds`)
    assert.ok(!text.includes('expectBlock') && !text.includes('expect_block'), `${name} never declares a block`)
    assert.ok(!text.includes('setTimeout'), `${name} has no custom timer loop`)
  }
  assert.ok(io.includes('recvmsg') && io.includes('sendmsg'), 'io uses stream socket message I/O')
  assert.ok(listen.includes("from 'rt:net'") && listeners.includes("from 'rt:net'"), 'listeners use rt:net')
  assert.ok(serve.includes('wait_entries'), 'serve is driven by wait_entries')
})

await test('present fences wait through waitAny and never sleep inline on a tick or bar thread', async () => {
  const fence = await source('../src/server/present-fence.js')
  const core = await source('../src/server/present/core.js')
  const presenter = await source('../src/x11p/presenter.js')
  assert.ok(fence.includes("from 'rt:os'") && fence.includes('waitAny'), 'sync files wait on the reactor')
  assert.ok(!fence.includes('shim.poll'), 'present-fence has no blocking shim.poll')
  assert.ok(!core.includes('wait_dmabuf_read'), 'present delivery never blocks inline on a dma-buf')
  assert.ok(!presenter.includes('sleep_ms') && !presenter.includes('setTimeout'), 'the presenter has no fence sleep')
  assert.ok(presenter.includes('consumed('), 'slot reuse is a non-blocking check')
})
