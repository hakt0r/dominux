// mesh-x11-auth-parallel — mesh opens its X11 role connections concurrently so
// startup pays one setup handshake instead of one per role.

import { assert, test } from 'test:runner'
import { open_x_connections } from '../src/mesh/connect.js'

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const fake_connection = (closed) => ({
  send: async () => 1,
  roundtrip: async () => new Uint8Array(32),
  close: async () => {
    closed.push('closed')
  },
})

await test('mesh opens every X11 role connection concurrently', async () => {
  const calls = []
  const closed = []
  const started = Date.now()
  const opened = await open_x_connections({
    env: { DISPLAY: ':3' },
    roles: ['source', 'proxy', 'inject'],
    x_connect: async (request) => {
      calls.push(request.role)
      await delay(25)
      return fake_connection(closed)
    },
  })
  const elapsed = Date.now() - started
  assert.ok(!(opened instanceof Error), opened?.message)
  assert.deepEqual(calls, ['source', 'proxy', 'inject'], 'roles still open in order')
  assert.equal(opened.opened.length, 3)
  assert.ok(elapsed < 55, `roles opened in parallel, took ${elapsed}ms instead of ~75ms`)
  await opened.close()
})

await test('a failed role closes every connection that already opened', async () => {
  const closed = []
  const opened = await open_x_connections({
    env: { DISPLAY: ':4' },
    roles: ['source', 'proxy'],
    x_connect: async (request) => {
      if (request.role === 'proxy') {
        await delay(5)
        throw new Error('connection refused')
      }
      await delay(20)
      return fake_connection(closed)
    },
  })
  assert.ok(opened instanceof Error)
  assert.ok(opened.message.includes('proxy'))
  assert.ok(opened.message.includes('connection refused'))
  assert.equal(closed.length, 1, 'the concurrently opened source connection is closed')
})
