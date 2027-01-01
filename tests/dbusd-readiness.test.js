import { assert, test } from 'test:runner'
import { mkdir, readFile, remove } from 'rt:io'
import { unix } from 'rt:net'
import { build_message, parse_message } from '../src/dbus/message.js'
import { create_framer } from '../src/dbusd/framing.js'
import { create_server } from '../src/dbusd/server.js'
import { open_bus_transport } from '../src/backend/dbusd.js'
import { run_dbus } from '../src/subsystems/dbus/index.js'

const ENCODER = new TextEncoder()
const DECODER = new TextDecoder()
const GUID = '0123456789abcdef0123456789abcdef'
const UID_HEX = '31303030'

const send_auth = async (sock) => {
  const auth = ENCODER.encode(`\0AUTH EXTERNAL ${UID_HEX}\r\nBEGIN\r\n`)
  assert.equal(await sock.sendmsg(auth, [], { timeout: 1000 }), auth.length)
  const answer = await sock.recvmsg({ timeout: 1000 })
  assert.ok(answer !== null && !(answer instanceof Error))
  assert.equal(DECODER.decode(answer.data), `OK ${GUID}\r\n`)
}

const recv_message = async (sock, framer) => {
  for (;;) {
    const chunk = await sock.recvmsg({ timeout: 1000 })
    assert.ok(chunk !== null && !(chunk instanceof Error), chunk?.message)
    const pushed = framer.push(chunk.data)
    assert.equal(pushed.error, null, pushed.error?.message)
    for (const frame of pushed.frames) {
      const message = parse_message(frame)
      assert.ok(!(message instanceof Error), message?.message)
      if (message.type === 'method_return') return message
    }
  }
}

await test('the real unix bus answers auth, Hello and GetId without polling', async () => {
  const root = `/tmp/dom-dbusd-ready-${Date.now()}-${Math.floor(Math.random() * 1000)}`
  const socket = `${root}/bus`
  const controller = new AbortController()
  const ready = Promise.withResolvers()
  try {
    await mkdir(root)
    const running = run_dbus({
      env: {
        DOMINUX_RUNTIME_DIR: root,
        DOMINUX_SCOPE: 'session',
        DOMINUX_DBUS_SOCKET: socket,
        DOMINUX_DBUS_POLL_MS: '2',
      },
      guid: GUID,
      service_dirs: [],
      ready: () => ready.resolve(),
      signal: controller.signal,
    })
    running.catch((error) => ready.resolve(error))
    const early = await ready.promise
    assert.ok(!(early instanceof Error), early?.message)
    const sock = await unix.connect({ path: socket })
    assert.ok(!(sock instanceof Error), sock?.message)
    try {
      await send_auth(sock)
      const framer = create_framer()
      const hello = build_message({
        type: 'method_call',
        serial: 1,
        destination: 'org.freedesktop.DBus',
        path: '/org/freedesktop/DBus',
        interface: 'org.freedesktop.DBus',
        member: 'Hello',
      })
      assert.equal(await sock.sendmsg(hello, [], { timeout: 1000 }), hello.length)
      const hello_reply = await recv_message(sock, framer)
      assert.equal(hello_reply.fields.replySerial, 1)
      assert.equal(typeof hello_reply.body[0], 'string')
      const id = build_message({
        type: 'method_call',
        serial: 2,
        destination: 'org.freedesktop.DBus',
        path: '/org/freedesktop/DBus',
        interface: 'org.freedesktop.DBus',
        member: 'GetId',
      })
      assert.equal(await sock.sendmsg(id, [], { timeout: 1000 }), id.length)
      const id_reply = await recv_message(sock, framer)
      assert.equal(id_reply.fields.replySerial, 2)
      assert.deepEqual(id_reply.body, [GUID])
    } finally {
      await sock.close()
    }
    controller.abort()
    await running
  } finally {
    controller.abort()
    await remove(root, { recursive: true })
  }
})

await test('the real unix transport is ready through direct server ticks', async () => {
  const root = `/tmp/dom-dbusd-tick-${Date.now()}-${Math.floor(Math.random() * 1000)}`
  const socket = `${root}/bus`
  try {
    await mkdir(root)
    const transport = await open_bus_transport({ path: socket, mode: 0o600 })
    assert.ok(!(transport instanceof Error), transport?.message)
    const server = create_server({ transport, guid: GUID, service_dirs: [] })
    assert.ok(!(server instanceof Error), server?.message)
    const sock = await unix.connect({ path: socket })
    assert.ok(!(sock instanceof Error), sock?.message)
    try {
      const auth = ENCODER.encode(`\0AUTH EXTERNAL ${UID_HEX}\r\nBEGIN\r\n`)
      await sock.sendmsg(auth, [], { timeout: 1000 })
      await server.tick()
      const answer = await sock.recvmsg({ timeout: 1000 })
      assert.ok(answer !== null && !(answer instanceof Error), answer?.message)
      assert.equal(DECODER.decode(answer.data), `OK ${GUID}\r\n`)
      const framer = create_framer()
      const hello = build_message({
        type: 'method_call',
        serial: 1,
        destination: 'org.freedesktop.DBus',
        path: '/org/freedesktop/DBus',
        interface: 'org.freedesktop.DBus',
        member: 'Hello',
      })
      await sock.sendmsg(hello, [], { timeout: 1000 })
      await server.tick()
      const reply = await recv_message(sock, framer)
      assert.equal(reply.fields.replySerial, 1)
    } finally {
      await sock.close()
      await server.close()
    }
  } finally {
    await remove(root, { recursive: true })
  }
})

await test('dbusd transport and loop carry no shim-poll or timer-sleep workaround', async () => {
  const files = [
    '../src/backend/dbusd.js',
    '../src/dbusd/wait.js',
    '../src/dbusd/loop.js',
    '../src/dbusd/io.js',
  ]
  for (const file of files) {
    const text = await readFile(new URL(file, import.meta.url).pathname, { encoding: 'utf8' })
    assert.ok(!text.includes('shim.poll'), `${file} still polls the FFI shim`)
    assert.ok(!text.includes('poll_ready'), `${file} still uses the shim poll helper`)
    assert.ok(!text.includes('setTimeout'), `${file} still sleeps on a timer`)
  }
  const backend = await readFile(new URL('../src/backend/dbusd.js', import.meta.url).pathname, { encoding: 'utf8' })
  assert.ok(backend.includes("from 'rt:net'"), 'the bus transport uses rt:net')
  assert.ok(backend.includes('waitAny'), 'the bus transport uses rt:os.waitAny')
  assert.ok(!backend.includes("from '../backend/sock.js'"), 'the bus transport no longer uses the shim socket layer')
  const wait = await readFile(new URL('../src/dbusd/wait.js', import.meta.url).pathname, { encoding: 'utf8' })
  assert.ok(wait.includes('waitAny'), 'the fd wait uses rt:os.waitAny')
  assert.ok(!wait.includes('rt:ffi'), 'the fd wait does not use FFI memory')
})
