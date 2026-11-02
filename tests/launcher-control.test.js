// launcher control — the one-line socket: the client's bytes, the server's
// accept/read/close, and both failure paths as values instead of throws.

import { test, assert } from 'test:runner'
import { open_control, send_command } from '../src/launcher/control.js'

const text_of = (bytes) => new TextDecoder().decode(bytes)

const fake_shim = (overrides = {}) => {
  const calls = { closed: [], sent: [] }
  const shim = {
    connect_unix: async () => 7,
    socket_unix: async () => 8,
    bind_unix: async () => 0,
    listen: async () => 0,
    accept: async () => 9,
    recv: async () => 5,
    send: async (fd, buffer, count) => count,
    alloc: async (size) => ({ size }),
    free: async () => 0,
    close: async (fd) => {
      calls.closed.push(fd)
      return 0
    },
    ...overrides,
  }
  return { shim, calls }
}

test('the client writes one line and closes its socket', async () => {
  const { shim, calls } = fake_shim()
  const sent = []
  const ok = await send_command('/tmp/l.sock', 'toggle', {
    shim_of: async () => shim,
    write: async (buffer, bytes) => sent.push(text_of(bytes)),
  })
  assert.equal(ok, true)
  assert.deepEqual(sent, ['toggle\n'])
  assert.deepEqual(calls.closed, [7])
})

test('a refused connect means no resident launcher, not an error', async () => {
  const { shim } = fake_shim({ connect_unix: async () => -1 })
  assert.equal(await send_command('/tmp/l.sock', 'toggle', { shim_of: async () => shim }), false)
})

test('the client survives a missing shim', async () => {
  const ok = await send_command('/tmp/l.sock', 'toggle', {
    shim_of: async () => {
      throw new Error('no shim')
    },
  })
  assert.equal(ok, false)
})

test('a listener that cannot bind returns null and closes its fd', async () => {
  const { shim, calls } = fake_shim({ bind_unix: async () => -1 })
  assert.equal(await open_control('/tmp/l.sock', { shim_of: async () => shim }), null)
  assert.deepEqual(calls.closed, [8])
})

test('the listener reads one command per connection and closes it', async () => {
  const { shim, calls } = fake_shim()
  const control = await open_control('/tmp/l.sock', {
    shim_of: async () => shim,
    read: async () => new TextEncoder().encode('show\n'),
  })
  assert.equal(await control.read(), 'show')
  assert.equal(calls.closed[0], 9)
  await control.close()
  assert.equal(calls.closed[1], 8)
})

test('an empty accept queue reads as null', async () => {
  const { shim } = fake_shim({ accept: async () => -1 })
  const control = await open_control('/tmp/l.sock', { shim_of: async () => shim })
  assert.equal(await control.read(), null)
})
