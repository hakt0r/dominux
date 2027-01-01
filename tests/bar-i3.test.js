// i3 IPC client — framed requests over a unix socket, workspace/title updates,
// timeouts and EOF closing.

import { assert, test } from 'test:runner'
import { connect_i3, i3_frame } from '../src/bar/i3.js'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

const timeout_error = () => {
  const error = new Error('rt:net unix: operation timed out')
  error.name = 'TimeoutError'
  error.code = 'ETIMEDOUT'
  return error
}

const fake_socket = () => {
  const sent = []
  const recv = []
  const closed_fds = []
  const incoming = []
  let closes = 0
  const sock = {
    sendmsg: async (bytes, fds, settings) => {
      sent.push({ bytes: Uint8Array.from(bytes), fds, settings })
      return bytes.length
    },
    recvmsg: async (settings) => {
      recv.push(settings)
      if (incoming.length === 0) throw timeout_error()
      const next = incoming.shift()
      if (next instanceof Error) throw next
      if (next === null) return null
      return next
    },
    closeFd: (fd) => closed_fds.push(fd),
    close: async () => {
      closes += 1
    },
  }
  return {
    sock,
    sent,
    recv,
    closed_fds,
    get closes() {
      return closes
    },
    push: (message) => incoming.push(message),
  }
}

const bytes_of = (...frames) => {
  const out = new Uint8Array(frames.reduce((sum, frame) => sum + frame.length, 0))
  let offset = 0
  for (const frame of frames) {
    out.set(frame, offset)
    offset += frame.length
  }
  return out
}

test('connect_i3 requests workspaces, tree and subscribe in i3 frames', async () => {
  const socket = fake_socket()
  const targets = []
  const adapter = {
    async connect(target) {
      targets.push(target)
      return socket.sock
    },
  }
  const connected = await connect_i3('/run/user/1000/i3/ipc', { unix: adapter })
  assert.ok(connected !== null)
  assert.deepEqual(targets, [{ path: '/run/user/1000/i3/ipc' }])
  assert.equal(socket.sent.length, 3)
  const first = socket.sent[0].bytes
  assert.equal(decoder.decode(first.subarray(0, 6)), 'i3-ipc')
  assert.equal(new DataView(first.buffer).getUint32(10, true), 1, 'GET_WORKSPACES')
  assert.equal(decoder.decode(socket.sent[2].bytes.subarray(14)), '["workspace","window"]')
  assert.deepEqual(socket.sent[0].fds, [])
  assert.equal(socket.sent[0].settings.timeout > 0, true)
  connected.close()
  await Promise.resolve()
  assert.equal(socket.closes, 1)
})

test('poll decodes workspace and focused-title replies from split frames', async () => {
  const socket = fake_socket()
  const connected = await connect_i3('/i3', { unix: { connect: async () => socket.sock } })
  const workspaces = i3_frame(1, JSON.stringify([{ num: 2, name: 'dev', focused: true, urgent: false }]))
  const tree = i3_frame(4, JSON.stringify({ nodes: [{ name: 'xterm', window: 7, focused: true }] }))
  const both = bytes_of(workspaces, tree)
  socket.push({ data: both.subarray(0, 9), fds: [] })
  socket.push({ data: both.subarray(9, 20), fds: [] })
  socket.push({ data: both.subarray(20), fds: [] })
  assert.equal(await connected.poll(), null, 'the first partial frame is buffered')
  assert.equal(await connected.poll(), null, 'the second partial frame is buffered')
  const status = await connected.poll()
  assert.deepEqual(status, {
    title: 'xterm',
    workspaces: [{ label: 'dev', focused: true, urgent: false }],
  })
  assert.equal(socket.recv[0].timeout > 0, true)
  const idle = await connected.poll()
  assert.equal(idle, null, 'a native recvmsg timeout is an idle poll')
  connected.close()
})

test('a workspace event asks for fresh workspaces and tree', async () => {
  const sent = []
  const incoming = [bytes_of(i3_frame(1, '[]'), i3_frame(4, '{"nodes":[]}'))]
  const sock = {
    sendmsg: async (bytes) => {
      sent.push(decoder.decode(bytes.subarray(14)))
      return bytes.length
    },
    recvmsg: async () => {
      if (incoming.length === 0) throw timeout_error()
      return { data: incoming.shift(), fds: [] }
    },
    close: async () => {},
  }
  const connected = await connect_i3('/i3', { unix: { connect: async () => sock } })
  await connected.poll()
  const before = sent.length
  incoming.push(bytes_of(i3_frame(0x80000000, JSON.stringify({ change: 'focus' }))))
  assert.equal(await connected.poll(), null)
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(sent.length, before + 2, 'workspace events re-request GET_WORKSPACES and GET_TREE')
  assert.deepEqual(sent.slice(-2), ['', ''])
  connected.close()
})

test('EOF closes the connection once and later polls report closed', async () => {
  const socket = fake_socket()
  const connected = await connect_i3('/i3', { unix: { connect: async () => socket.sock } })
  socket.push(null)
  assert.deepEqual(await connected.poll(), { closed: true })
  assert.equal(socket.closes, 1)
  assert.deepEqual(await connected.poll(), { closed: true })
  connected.close()
  await Promise.resolve()
  assert.equal(socket.closes, 1)
})

test('AbortError is treated as a closed socket and extra fds are closed', async () => {
  const socket = fake_socket()
  const connected = await connect_i3('/i3', { unix: { connect: async () => socket.sock } })
  const frames = bytes_of(i3_frame(1, '[]'), i3_frame(4, '{"nodes":[]}'))
  socket.push({ data: frames, fds: [41, 42] })
  await connected.poll()
  await Promise.resolve()
  assert.deepEqual(socket.closed_fds, [41, 42])
  const abort = new Error('The operation was aborted')
  abort.name = 'AbortError'
  socket.push(abort)
  assert.deepEqual(await connected.poll(), { closed: true })
  assert.equal(socket.closes, 1)
})

test('a missing or invalid i3 socket stays unavailable', async () => {
  assert.equal(await connect_i3(''), null)
  assert.equal(await connect_i3(null), null)
  const failed = { connect: async () => new Error('ENOENT') }
  assert.equal(await connect_i3('/missing', { unix: failed }), null)
})
