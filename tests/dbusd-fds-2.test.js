import { assert, test } from 'test:runner'
import { mkdir, remove } from 'rt:io'
import { build_message, parse_message } from '../src/dbus/message.js'
import { authenticate } from '../src/dbus/auth.js'
import { open_socket } from '../src/dbus/socket.js'
import { create_framer } from '../src/dbusd/framing.js'
import { run_dbus } from '../src/subsystems/dbus/index.js'
import { load_shim } from '../src/backend/shim.js'
import { create_loopback_transport } from '../src/dbusd/loopback.js'
import { create_server } from '../src/dbusd/server.js'
import { DRIVER_INTERFACE, DRIVER_NAME, DRIVER_PATH } from '../src/dbusd/errors.js'
import {
  bytes_of,
  concat,
  connect_hello,
  connect_raw,
  DECODER,
  driver_call,
  ENCODER,
  fd_message,
  GUID,
  make_bus,
  make_client,
  next_serial,
  raw_hello,
  read_raw,
  send_call,
  sleep,
  take_messages,
  UID,
  UID_HEX,
} from './dbusd-fds-helpers.js'
await test('FD queue overflow disconnects the slow reader and closes all queued FDs', async () => {
  const { transport, server } = make_bus({ max_queue_fds: 1 })
  const a = await connect_hello(server, transport)
  const b = await connect_hello(server, transport)
  b.client.raw.set_writable(false)
  a.client.raw.send(fd_message(b.unique, next_serial(a.client)), [81])
  await server.tick()
  a.client.raw.send(fd_message(b.unique, next_serial(a.client)), [82])
  await server.tick()
  assert.equal(b.client.raw.closed, true)
  assert.ok(transport.closed_fds.includes(81))
  assert.ok(transport.closed_fds.includes(82))
})
await test('FD passing disabled rejects received FDs and auth negotiation', async () => {
  const { transport, server } = make_bus({ allow_unix_fd: false })
  const client = make_client(transport)
  client.raw.send(bytes_of(`\0AUTH EXTERNAL ${UID_HEX}\r\nNEGOTIATE_UNIX_FD\r\nBEGIN\r\n`))
  await server.tick()
  const text = DECODER.decode(client.raw.take())
  assert.match(text, /ERROR/)
  const a = await connect_hello(server, transport)
  const b = await connect_hello(server, transport)
  a.client.raw.send(fd_message(b.unique, next_serial(a.client)), [83])
  await server.tick()
  assert.equal(a.client.raw.closed, true)
  assert.ok(transport.closed_fds.includes(83))
})
await test('real kernel SCM_RIGHTS delivers a usable FD through the unix listener', async () => {
  const root = `/tmp/dom-dbusd-realfd-${Date.now()}-${Math.floor(Math.random() * 1000)}`
  const controller = new AbortController()
  let resolve_ready = null
  const ready = new Promise((resolve) => {
    resolve_ready = resolve
  })
  try {
    await mkdir(root)
    const socket = `${root}/bus`
    const running = run_dbus({
      env: {
        DOMINUX_RUNTIME_DIR: root,
        DOMINUX_SCOPE: 'session',
        DOMINUX_DBUS_SOCKET: socket,
        DOMINUX_DBUS_POLL_MS: '2',
      },
      guid: GUID,
      service_dirs: [],
      ready: () => resolve_ready(),
      signal: controller.signal,
      sleep: () => sleep(1),
    })
    running.catch((error) => resolve_ready(error))
    await ready
    const a = await connect_raw(socket)
    const b = await connect_raw(socket)
    try {
      await raw_hello(a)
      await raw_hello(b)
      const shim = await load_shim()
      const memfd = await shim.memfd_create('dominus-dbusd-fd-probe', 4)
      assert.ok(Number.isInteger(memfd) && memfd >= 0)
      try {
        const sent = await a.link.send(
          build_message({
            type: 'method_call',
            serial: 2,
            destination: b.unique,
            path: '/fd',
            interface: 'org.example.Fd',
            member: 'Pass',
            signature: 'h',
            body: [0],
            unixFds: 1,
          }),
          [memfd],
        )
        assert.ok(!(sent instanceof Error), sent?.message)
        const received = await read_raw(
          b,
          (message) => message.type === 'method_call' && message.fields.member === 'Pass',
        )
        assert.ok(received !== null)
        assert.equal(received.fields.sender, a.unique)
        assert.equal(received.fields.unixFds, 1)
        const fds = b.link.take_fds()
        assert.equal(fds.length, 1)
        assert.notEqual(fds[0], memfd)
        assert.equal(await shim.fd_size(fds[0]), 4)
        for (const fd of fds) await shim.close(fd)
      } finally {
        await shim.close(memfd)
      }
    } finally {
      await a.link.close()
      await b.link.close()
    }
    controller.abort()
    await running
  } finally {
    controller.abort()
    await remove(root, { recursive: true })
  }
})
