// audio control client — JSON-lines requests over injected socket primitives.

import { assert, test } from 'test:runner'
import { control_socket_path, create_control_client, request_control } from '../src/audio/control.js'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

const fake_socket = (responses = []) => {
  const sent = []
  const chunks = [...responses]
  let closes = 0
  let polls = 0
  return {
    sent,
    get closes() {
      return closes
    },
    get polls() {
      return polls
    },
    connect: async () => 10,
    send: async (fd, bytes) => {
      assert.equal(fd, 10)
      sent.push(decoder.decode(bytes))
      return bytes.length
    },
    recv: async () => {
      if (chunks.length === 0) return { eof: true, bytes: new Uint8Array(0) }
      const next = chunks.shift()
      if (next instanceof Error) throw next
      return { eof: false, bytes: encoder.encode(next) }
    },
    poll: async () => {
      polls += 1
      return true
    },
    close: async (fd) => {
      assert.equal(fd, 10)
      closes += 1
    },
  }
}

test('control client sends JSON lines, parses replies and closes once', async () => {
  const sock = fake_socket(['{"ok":true,"state":{"sink":"a"}}\n', '{"ok":true}\n'])
  const client = await create_control_client({
    path: '/run/dominux/session/audio/control',
    connect_unix: sock.connect,
    send: sock.send,
    recv: sock.recv,
    poll: sock.poll,
    close: sock.close,
  })
  assert.ok(!(client instanceof Error), client?.message)
  assert.equal(client.path, '/run/dominux/session/audio/control')
  assert.equal(client.fd, 10)
  const snapshot = await client.snapshot()
  assert.deepEqual(snapshot, { ok: true, state: { sink: 'a' } })
  const defaulted = await client.set_default('mic', true)
  assert.deepEqual(defaulted, { ok: true })
  assert.deepEqual(sock.sent, [
    '{"op":"snapshot"}\n',
    '{"op":"set_default","name":"mic","source":true}\n',
  ])
  assert.equal(await client.close(), null)
  assert.equal(await client.close(), null)
  assert.equal(sock.closes, 1)
  const closed = await client.snapshot()
  assert.ok(closed instanceof Error)
})

test('control client assembles chunked replies and chains pipelined requests', async () => {
  const sock = fake_socket(['{"ok":', 'true}\n', '{"ok":true,"levels":1}\n'])
  const client = await create_control_client({
    path: '/x/audio/control',
    connect_unix: sock.connect,
    send: sock.send,
    recv: sock.recv,
    poll: sock.poll,
    close: sock.close,
  })
  const first = client.snapshot()
  const second = client.levels()
  assert.deepEqual(await first, { ok: true })
  assert.deepEqual(await second, { ok: true, levels: 1 })
  assert.deepEqual(sock.sent, ['{"op":"snapshot"}\n', '{"op":"levels"}\n'])
  await client.close()
})

test('control client maps transport failures and malformed JSON to Errors', async () => {
  const no_path = await create_control_client({ path: '' })
  assert.ok(no_path instanceof Error)
  const refused = await create_control_client({
    path: '/x/audio/control',
    connect_unix: async () => {
      throw new Error('ENOENT')
    },
  })
  assert.ok(refused instanceof Error)
  assert.match(refused.message, /ENOENT/)

  const malformed = fake_socket(['not json\n'])
  const bad_json = await create_control_client({
    path: '/x/audio/control',
    connect_unix: malformed.connect,
    send: malformed.send,
    recv: malformed.recv,
    poll: malformed.poll,
    close: malformed.close,
  })
  const invalid = await bad_json.snapshot()
  assert.ok(invalid instanceof Error)
  assert.match(invalid.message, /invalid control response JSON/)
  await bad_json.close()

  const eof = fake_socket([])
  const closed_peer = await create_control_client({
    path: '/x/audio/control',
    connect_unix: eof.connect,
    send: eof.send,
    recv: eof.recv,
    poll: eof.poll,
    close: eof.close,
  })
  const gone = await closed_peer.snapshot()
  assert.ok(gone instanceof Error)
  assert.match(gone.message, /connection closed/)
  await closed_peer.close()

  const silent = fake_socket(['{"ok":true}\n'])
  const timed_out = await create_control_client({
    path: '/x/audio/control',
    timeout_ms: 0,
    connect_unix: silent.connect,
    send: silent.send,
    recv: silent.recv,
    poll: async () => false,
    close: silent.close,
  })
  const timeout = await timed_out.snapshot()
  assert.ok(timeout instanceof Error)
  assert.match(timeout.message, /timed out/)
  await timed_out.close()
})

test('request_control opens, performs one request and closes', async () => {
  const sock = fake_socket(['{"ok":true,"devices":[]}\n'])
  const response = await request_control('/x/audio/control', { op: 'devices' }, {
    connect_unix: sock.connect,
    send: sock.send,
    recv: sock.recv,
    poll: sock.poll,
    close: sock.close,
  })
  assert.deepEqual(response, { ok: true, devices: [] })
  assert.equal(sock.closes, 1)
  assert.deepEqual(sock.sent, ['{"op":"devices"}\n'])
  assert.equal(control_socket_path('/run/dominux/'), '/run/dominux/audio/control')
  assert.ok(control_socket_path('') instanceof Error)
})

const fake_unix_socket = (responses = [], options = {}) => {
  const sent = []
  const recv_settings = []
  const queue = [...responses]
  let closes = 0
  const sock = {
    fd: 12,
    sendmsg: async (bytes, fds, settings) => {
      if (typeof options.send === 'function') return options.send(bytes, fds, settings)
      sent.push(decoder.decode(bytes))
      return bytes.length
    },
    recvmsg: async (settings) => {
      recv_settings.push(settings)
      if (typeof options.recv === 'function') return options.recv(settings)
      if (queue.length === 0) return null
      const next = queue.shift()
      if (next instanceof Error) throw next
      if (next === null) return null
      return { data: typeof next === 'string' ? encoder.encode(next) : next, fds: [] }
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
    get closes() {
      return closes
    },
  }
}

test('control client uses rt:net unix sockets with path targets and streamed replies', async () => {
  const fake = fake_unix_socket(['{"ok":true,"state":', '{"sink":"a"}}\n', '{"ok":true}\n'])
  const targets = []
  const client = await create_control_client({
    path: '/run/dominux/audio/control',
    unix: {
      async connect(target) {
        targets.push(target)
        return fake.sock
      },
    },
  })
  assert.ok(!(client instanceof Error), client?.message)
  assert.deepEqual(targets, [{ path: '/run/dominux/audio/control' }])
  assert.equal(client.fd, 12)
  assert.deepEqual(await client.snapshot(), { ok: true, state: { sink: 'a' } })
  assert.deepEqual(await client.levels(), { ok: true })
  assert.deepEqual(fake.sent, ['{"op":"snapshot"}\n', '{"op":"levels"}\n'])
  assert.equal(fake.recv_settings.every((settings) => settings.timeout >= 1), true)
  assert.equal(await client.close(), null)
  assert.equal(await client.close(), null)
  assert.equal(fake.closes, 1)
})

test('control client maps rt:net timeouts, aborts, EOF and connect codes to Errors', async () => {
  const timeout_error = () =>
    Object.assign(new Error('rt:net unix: operation timed out'), { name: 'TimeoutError', code: 'ETIMEDOUT' })
  const abort_error = () => Object.assign(new Error('aborted'), { name: 'AbortError' })
  const refused = Object.assign(new Error('No such file or directory (os error 2)'), {
    name: 'NotFound',
    code: 'ENOENT',
  })
  const failed = await create_control_client({
    path: '/missing',
    unix: { connect: async () => { throw refused } },
  })
  assert.ok(failed instanceof Error)
  assert.match(failed.message, /ENOENT/)
  assert.equal(failed.code, 'ENOENT')

  const aborted_connect = await create_control_client({
    path: '/x',
    unix: { connect: async () => { throw abort_error() } },
  })
  assert.ok(aborted_connect instanceof Error)
  assert.match(aborted_connect.message, /connection closed/)

  for (const [name, handler, pattern] of [
    ['recv timeout', { recv: async () => { throw timeout_error() } }, /timed out/],
    ['recv abort', { recv: async () => { throw abort_error() } }, /connection closed/],
    ['recv eof', { recv: async () => null }, /connection closed/],
    ['send timeout', { send: async () => { throw timeout_error() } }, /timed out/],
    ['send closed', { send: async () => 0 }, /connection closed/],
  ]) {
    const fake = fake_unix_socket([], handler)
    const client = await create_control_client({
      path: '/x/audio/control',
      unix: { connect: async () => fake.sock },
    })
    const result = await client.snapshot()
    assert.ok(result instanceof Error, name)
    assert.match(result.message, pattern, name)
    await client.close()
  }
})
