// tray ipc client — rt:net unix transport, framed requests, pending frames and
// native timeout/abort/EOF error shapes.

import { assert, test } from 'test:runner'
import { create_ipc_client } from '../src/tray/ipc/socket.js'
import { decode_frames, encode_frame } from '../src/tray/ipc/protocol.js'

const timeout_error = () =>
  Object.assign(new Error('rt:net unix: operation timed out'), { name: 'TimeoutError', code: 'ETIMEDOUT' })
const abort_error = () => Object.assign(new Error('aborted'), { name: 'AbortError' })

const fake_socket = (handlers = {}) => {
  const sent = []
  const recv_settings = []
  const incoming = []
  let closes = 0
  const sock = {
    sendmsg: async (bytes, fds, settings) => {
      if (typeof handlers.send === 'function') return handlers.send(bytes, fds, settings)
      sent.push(Uint8Array.from(bytes))
      return bytes.length
    },
    recvmsg: async (settings) => {
      recv_settings.push(settings)
      if (typeof handlers.recv === 'function') return handlers.recv(settings)
      if (incoming.length === 0) throw timeout_error()
      const next = incoming.shift()
      if (next instanceof Error) throw next
      if (next === null) return null
      return { data: next, fds: [] }
    },
    closeFd: () => {},
    close: async () => {
      closes += 1
    },
  }
  return {
    sock,
    sent,
    recv_settings,
    incoming,
    get closes() {
      return closes
    },
    push: (bytes) => incoming.push(bytes),
  }
}

const concat = (left, right) => {
  const out = new Uint8Array(left.length + right.length)
  out.set(left, 0)
  out.set(right, left.length)
  return out
}

test('the client connects with rt:net unix, sends frames and correlates replies', async () => {
  const fake = fake_socket()
  const targets = []
  const client = create_ipc_client({
    path: '/tmp/control',
    connect: async (target) => {
      targets.push(target)
      return fake.sock
    },
  })
  assert.equal(await client.open(), null)
  assert.deepEqual(targets, ['/tmp/control'])
  const welcome = encode_frame({ v: 1, type: 'welcome', service: 'test' })
  const reply = encode_frame({ v: 1, type: 'reply', seq: 1, ok: true, pong: true })
  fake.push(concat(welcome.subarray(0, 3), concat(welcome.subarray(3), reply.subarray(0, 2))))
  fake.push(reply.subarray(2))
  const seen = []
  const result = await client.request({ type: 'ping' }, { on_frame: (frame) => seen.push(frame) })
  assert.equal(result.ok, true)
  assert.equal(result.pong, true)
  assert.ok(seen.some((frame) => frame.message?.type === 'welcome'))
  const decoded = decode_frames(fake.sent[0])
  assert.equal(decoded.frames.length, 1)
  assert.equal(decoded.frames[0].message.type, 'ping')
  assert.equal(decoded.frames[0].message.seq, 1)
  assert.equal(fake.recv_settings.every((settings) => settings.timeout >= 1), true)
  assert.equal(await client.close(), null)
  assert.equal(fake.closes, 1)
})

test('the unix adapter receives {path} targets', async () => {
  const fake = fake_socket()
  const targets = []
  const client = create_ipc_client({
    path: '/tmp',
    unix: {
      async connect(target) {
        targets.push(target)
        return fake.sock
      },
    },
  })
  assert.equal(await client.open(), null)
  assert.deepEqual(targets, [{ path: '/tmp' }])
  await client.close()
})

test('native recv timeouts map to a request timeout without spinning', async () => {
  const fake = fake_socket({ recv: async () => { throw timeout_error() } })
  const client = create_ipc_client({ path: '/x', connect: async () => fake.sock })
  const started = Date.now()
  const result = await client.request({ type: 'slow' }, { timeout_ms: 2000 })
  assert.ok(result instanceof Error)
  assert.match(result.message, /request timed out/)
  assert.ok(Date.now() - started < 1000, 'an immediate native timeout is not retried in a busy loop')
  await client.close()
})

test('EOF, aborts and send timeouts become Error values', async () => {
  const eof_socket = fake_socket({ recv: async () => null })
  const eof_client = create_ipc_client({ path: '/x', connect: async () => eof_socket.sock })
  const closed = await eof_client.request({ type: 'ping' })
  assert.ok(closed instanceof Error)
  assert.match(closed.message, /connection closed/)
  assert.equal(eof_client.connected(), false)

  const abort_socket = fake_socket({ recv: async () => { throw abort_error() } })
  const abort_client = create_ipc_client({ path: '/x', connect: async () => abort_socket.sock })
  const aborted = await abort_client.request({ type: 'ping' })
  assert.ok(aborted instanceof Error)
  assert.match(aborted.message, /connection closed/)
  assert.ok(abort_client.last_error instanceof Error)

  const send_socket = fake_socket({ send: async () => { throw timeout_error() } })
  const send_client = create_ipc_client({ path: '/x', connect: async () => send_socket.sock })
  const timed_out = await send_client.send({ type: 'ping' })
  assert.ok(timed_out instanceof Error)
  assert.match(timed_out.message, /write timed out/)
  await send_client.close()
})

test('connect failures keep ENOENT codes and a legacy injected connection still works', async () => {
  const refused = Object.assign(new Error('No such file or directory (os error 2)'), {
    name: 'NotFound',
    code: 'ENOENT',
  })
  const missing = create_ipc_client({
    path: '/missing',
    connect: async () => { throw refused },
  })
  const failed = await missing.open()
  assert.ok(failed instanceof Error)
  assert.match(failed.message, /ENOENT/)
  assert.equal(failed.code, 'ENOENT')

  const legacy_frames = [
    encode_frame({ v: 1, type: 'reply', seq: 1, ok: true, legacy: true }),
  ]
  let writes = 0
  const legacy = {
    fd: 5,
    send: async (bytes) => {
      writes += 1
      return writes === 1 ? null : bytes.length
    },
    wait: async (events) => events,
    recv: async () => {
      const next = legacy_frames.shift()
      return next === undefined ? { eof: true } : { eof: false, bytes: next }
    },
    close: async () => {},
  }
  const client = create_ipc_client({ path: '/x', connect: async () => legacy })
  const reply = await client.request({ type: 'ping' })
  assert.equal(reply.ok, true)
  assert.equal(reply.legacy, true)
  await client.close()
})
