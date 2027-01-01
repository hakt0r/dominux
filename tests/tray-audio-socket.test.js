// tray audio control socket — rt:net unix client framing, error mapping and
// lane semantics on the shared connection.

import { assert, test } from 'test:runner'
import { create_control_client } from '../src/tray/audio/service_socket.js'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

const timeout_error = () =>
  Object.assign(new Error('rt:net unix: operation timed out'), { name: 'TimeoutError', code: 'ETIMEDOUT' })
const abort_error = () => Object.assign(new Error('aborted'), { name: 'AbortError' })
const refused_error = () =>
  Object.assign(new Error('Connection refused (os error 111)'), { name: 'ConnectionRefused', code: 'ECONNREFUSED' })

const fake_socket = (handlers = {}) => {
  const requests = []
  const recv_settings = []
  const chunks = []
  let closes = 0
  const sock = {
    sendmsg: async (bytes, fds, settings) => {
      if (typeof handlers.send === 'function') return handlers.send(bytes, fds, settings)
      const request = JSON.parse(decoder.decode(bytes).replace(/\n$/, ''))
      requests.push(request)
      if (typeof handlers.reply === 'function') {
        const reply = handlers.reply(request)
        for (const item of Array.isArray(reply) ? reply : reply === undefined ? [] : [reply]) {
          chunks.push(typeof item === 'string' && !item.endsWith('\n') ? encoder.encode(`${item}\n`) : encoder.encode(item))
        }
      }
      return bytes.length
    },
    recvmsg: async (settings) => {
      recv_settings.push(settings)
      if (typeof handlers.recv === 'function') return handlers.recv(settings)
      if (chunks.length === 0) throw timeout_error()
      const next = chunks.shift()
      return next === null ? null : { data: next, fds: [] }
    },
    closeFd: () => {},
    close: async () => {
      closes += 1
    },
  }
  return {
    sock,
    requests,
    recv_settings,
    chunks,
    get closes() {
      return closes
    },
  }
}

test('the control client connects with rt:net unix and interleaves push and reply lines', async () => {
  const fake = fake_socket({
    reply: () => ['{"type":"snapshot","state":{"sink":"x"}}', '{"ok":true,"state":{"sink":"x"}}'],
  })
  const targets = []
  const pushes = []
  const client = create_control_client({
    path: '/run/dominux/audio/control',
    unix: {
      async connect(target) {
        targets.push(target)
        return fake.sock
      },
    },
    on_push: (message) => pushes.push(message),
  })
  assert.equal(await client.open(), null)
  assert.deepEqual(targets, [{ path: '/run/dominux/audio/control' }])
  assert.deepEqual(await client.request('snapshot'), { ok: true, state: { sink: 'x' } })
  assert.deepEqual(fake.requests, [{ op: 'snapshot' }])
  assert.equal(pushes.length, 1)
  assert.equal(pushes[0].type, 'snapshot')
  assert.equal(fake.recv_settings.every((settings) => settings.timeout >= 1), true)
  await client.close()
  assert.equal(fake.closes, 1)
})

test('connect failures keep error codes and map aborts to closed', async () => {
  const missing = Object.assign(new Error('No such file or directory (os error 2)'), {
    name: 'NotFound',
    code: 'ENOENT',
  })
  const refused = create_control_client({
    path: '/x',
    unix: { connect: async () => { throw refused_error() } },
  })
  const refusal = await refused.open()
  assert.ok(refusal instanceof Error)
  assert.match(refusal.message, /ECONNREFUSED/)
  assert.equal(refusal.transport, true)

  const absent = create_control_client({
    path: '/missing',
    unix: { connect: async () => { throw missing } },
  })
  const failure = await absent.open()
  assert.ok(failure instanceof Error)
  assert.match(failure.message, /ENOENT/)

  const aborted = create_control_client({
    path: '/x',
    unix: { connect: async () => { throw abort_error() } },
  })
  const cancelled = await aborted.open()
  assert.ok(cancelled instanceof Error)
  assert.match(cancelled.message, /connection closed/)
})

test('request errors map native timeout, abort and EOF shapes', async () => {
  const cases = [
    ['recv timeout', { recv: async () => { throw timeout_error() } }, /timed out/],
    ['recv abort', { recv: async () => { throw abort_error() } }, /connection closed/],
    ['recv eof', { recv: async () => null }, /connection closed/],
    ['send timeout', { send: async () => { throw timeout_error() } }, /timed out/],
  ]
  for (const [name, handlers, pattern] of cases) {
    const fake = fake_socket(handlers)
    const client = create_control_client({
      path: '/x',
      unix: { connect: async () => fake.sock },
      on_push: () => {},
    })
    const result = await client.request('snapshot')
    assert.ok(result instanceof Error, name)
    assert.match(result.message, pattern, name)
    await client.close()
  }
})
