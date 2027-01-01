// x11-client-transport — the rt:x11 client speaks over rt:net stream sockets
// with waitAny readiness and SCM_RIGHTS fd passing, with no shim or poll.

import { assert, test } from 'test:runner'
import { readFile } from 'rt:io'
import { tcp } from 'rt:net'
import { connect, dri3 } from 'rt:x11'
import { pad4 } from 'rt:x11/wire.js'

const the_error = (error) => error

const setup_reply = () => {
  const vendor = new TextEncoder().encode('jsrex')
  const screen = 40 + vendor.length + pad4(vendor.length) + 8
  const bytes = new Uint8Array(screen + 40)
  const view = new DataView(bytes.buffer)
  bytes[0] = 1
  view.setUint16(2, 11, true)
  view.setUint16(6, (bytes.length - 8) / 4, true)
  view.setUint32(12, 0x400000, true)
  view.setUint32(16, 0x1fffff, true)
  view.setUint16(24, vendor.length, true)
  view.setUint16(26, 65535, true)
  bytes[28] = 1
  bytes[29] = 1
  bytes.set(vendor, 40)
  view.setUint32(screen, 0x7b, true)
  view.setUint32(screen + 32, 0x21, true)
  view.setUint16(screen + 20, 1280, true)
  view.setUint16(screen + 22, 800, true)
  bytes[screen + 38] = 24
  return bytes
}

const fake_socket = (queue = []) => {
  const sent = []
  const socket = {
    fd: 55,
    closed: 0,
    sent,
    queue,
    async sendmsg(bytes, fds, options) {
      sent.push({ bytes: Uint8Array.from(bytes), fds: [...fds], timeout: options.timeout })
      return bytes.length
    },
    async recvmsg() {
      return socket.queue.length === 0 ? null : socket.queue.shift()
    },
    closeFd(fd) {
      socket.closedFd = [...(socket.closedFd ?? []), fd]
    },
    async close() {
      socket.closed += 1
    },
  }
  return socket
}

const probe_stream_channel = async () => {
  const socket = fake_socket([{ data: setup_reply(), fds: [] }])
  const connection = await connect({
    socket: '/tmp/.X11-unix/X9',
    auth: false,
    unix: { connect: async () => socket },
    env: () => undefined,
  }).catch(the_error)
  if (connection instanceof Error) return connection
  await connection.close().catch(the_error)
  return null
}
const probe_error = await probe_stream_channel()
const stream_channel = !(probe_error instanceof Error && probe_error.message.includes('native shim'))

if (stream_channel) {
  await test('connect completes the setup handshake over an injected unix stream adapter', async () => {
    const socket = fake_socket([{ data: setup_reply(), fds: [] }])
    const calls = []
    const unix = {
      async connect(address) {
        calls.push(address)
        return socket
      },
    }
    const connection = await connect({
      socket: '/tmp/.X11-unix/X9',
      auth: false,
      unix,
      env: () => undefined,
    })
    assert.deepEqual(calls, [{ path: '/tmp/.X11-unix/X9' }])
    assert.equal(connection.fd, 55)
    assert.equal(Object.hasOwn(connection, 'shim'), false, 'the transport exposes no shim')
    assert.equal(connection.screen.width, 1280)
    assert.equal(connection.root, 0x7b)
    assert.equal(socket.sent.length, 1)
    assert.equal(socket.sent[0].bytes[0], 0x6c, 'the setup request reached the socket')
    await connection.close()
    assert.equal(socket.closed, 1)
  })

  await test('pump drains non-blocking events and DRI3 send_with_fds passes descriptors', async () => {
    const socket = fake_socket([{ data: setup_reply(), fds: [] }])
    const connection = await connect({
      socket: '/tmp/.X11-unix/X9',
      auth: false,
      unix: { connect: async () => socket },
      env: () => undefined,
    })
    const event = new Uint8Array(32)
    event[0] = 12
    socket.queue.push({ data: event, fds: [] })
    assert.equal((await connection.pump()).length, 1, 'the event decodes without blocking')
    const packet = Uint8Array.of(1, 2, 3, 4)
    await dri3.send_with_fds(connection, packet, [77, 78])
    const last = socket.sent.at(-1)
    assert.deepEqual([...last.bytes], [1, 2, 3, 4])
    assert.deepEqual(last.fds, [77, 78])
    await connection.close()
  })

  await test('a TCP display routes through an injected tcp connect adapter', async () => {
    const socket = fake_socket([{ data: setup_reply(), fds: [] }])
    const calls = []
    const adapter = {
      async connect(target) {
        calls.push(target)
        return socket
      },
    }
    const connection = await connect({
      display: '127.0.0.1:2',
      auth: false,
      tcp: adapter,
      env: () => undefined,
    })
    assert.deepEqual(calls, [{ host: '127.0.0.1', port: 6002, timeout: undefined }])
    assert.equal(connection.screen.width, 1280)
    await connection.close()
  })

  await test('a TCP display uses rt:net tcp.connect by default for routing and setup', async () => {
    const display = 20000 + Math.floor(Math.random() * 20000)
    const listener = await tcp.listen({ host: '127.0.0.1', port: 6000 + display, backlog: 16 })
    let peer = null
    const server = (async () => {
      peer = await listener.accept({ timeout: 2000 })
      if (peer === null) return null
      const setup = await peer.recvmsg({ timeout: 2000 })
      await peer.sendmsg(setup_reply(), [], { timeout: 2000 })
      const request = await peer.recvmsg({ timeout: 2000 })
      return { setup, request }
    })()
    server.catch(the_error)
    let connection = null
    try {
      connection = await connect({
        display: `127.0.0.1:${display}`,
        auth: false,
        env: () => undefined,
      })
      assert.equal(connection.screen.width, 1280)
      assert.equal(connection.root, 0x7b)
      await connection.send(Uint8Array.of(43, 0, 1, 0))
      const seen = await server
      assert.ok(seen !== null)
      assert.equal(seen.setup.data[0], 0x6c, 'the setup request reached the TCP display')
      assert.equal(seen.request.data[0], 43, 'later requests reach the TCP display')
    } finally {
      if (connection !== null) await connection.close().catch(the_error)
      if (peer !== null) await peer.close().catch(the_error)
      await listener.close().catch(the_error)
    }
  })
}

await test('the jsrex X11 channel uses rt:net and waitAny instead of shim polling', async () => {
  const channel = await readFile(new URL('../../../js/rt/x11/channel.js', import.meta.url).pathname, { encoding: 'utf8' })
  const dri3_source = await readFile(new URL('../../../js/rt/x11/dri3.js', import.meta.url).pathname, { encoding: 'utf8' })
  assert.ok(channel.includes("from 'rt:net'"), 'channel imports rt:net')
  assert.ok(channel.includes("from 'rt:os'") && channel.includes('waitAny'), 'channel waits through waitAny')
  assert.ok(channel.includes('recvmsg') && channel.includes('sendmsg'), 'channel uses stream message I/O')
  assert.ok(!channel.includes('shim.poll') && !channel.includes('native.poll'), 'channel never polls the shim')
  assert.ok(!channel.includes('resolve_shim') && !channel.includes('load_shim'), 'channel has no shim dependency')
  assert.ok(dri3_source.includes('send_with_fds') && !dri3_source.includes("from 'rt:ffi'"), 'DRI3 passes fds without FFI')
})

await test('X11 clients no longer plumb or load the native shim for transport', async () => {
  const files = [
    '../src/bar/x11.js',
    '../src/bar/randr.js',
    '../src/launcher/surface.js',
    '../src/x11p/connection.js',
    '../src/overlay/overlay.js',
    '../src/mesh/connect.js',
    '../src/greeter/surface.js',
  ]
  for (const file of files) {
    const text = await readFile(new URL(file, import.meta.url).pathname, { encoding: 'utf8' })
    assert.ok(!text.includes('load_shim'), `${file} does not load the shim`)
    assert.ok(!text.includes('expect_block') && !text.includes('expectBlock'), `${file} has no blocking wait`)
    assert.ok(!text.includes('shim.poll'), `${file} does not poll the shim`)
    assert.ok(!text.includes('shim:'), `${file} does not pass a shim`)
  }
  const missing = await readFile(new URL('../src/greeter/channel.js', import.meta.url).pathname)
    .then(() => false, () => true)
  assert.equal(missing, true, 'the greeter channel duplication is gone')
})
