import { test, assert } from 'test:runner'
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

const ENCODER = new TextEncoder()
const DECODER = new TextDecoder()
const GUID = '0123456789abcdef0123456789abcdef'
const UID = 1000
const UID_HEX = '31303030'

const bytes_of = (text) => ENCODER.encode(text)

const concat = (parts) => {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

const make_bus = (options = {}) => {
  const transport = create_loopback_transport()
  const server = create_server({ transport, guid: GUID, ...options })
  assert.ok(!(server instanceof Error), server?.message)
  return { transport, server }
}

const make_client = (transport) => {
  const raw = transport.connect({ peer: { pid: 42, uid: UID, gid: 1000 } })
  return { raw, framer: create_framer(), serial: 0 }
}

const next_serial = (client) => {
  client.serial += 1
  return client.serial
}

const take_messages = (client) => {
  const bytes = client.raw.take()
  if (bytes.length === 0) return []
  const result = client.framer.push(bytes)
  assert.equal(result.error, null, result.error?.message)
  return result.frames.map((frame) => parse_message(frame))
}

const send_call = async (server, client, fields) => {
  const serial = fields.serial ?? next_serial(client)
  client.raw.send(build_message({ type: 'method_call', serial, ...fields }))
  await server.tick()
  const messages = take_messages(client)
  return {
    serial,
    messages,
    reply: messages.find((item) => item.type === 'method_return' && item.fields.replySerial === serial) ?? null,
    error: messages.find((item) => item.type === 'error' && item.fields.replySerial === serial) ?? null,
  }
}

const driver_call = (server, client, member, signature = '', body = []) =>
  send_call(server, client, {
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: DRIVER_INTERFACE,
    member,
    signature,
    body,
  })

const connect_hello = async (server, transport) => {
  const client = make_client(transport)
  client.raw.send(bytes_of(`\0AUTH EXTERNAL ${UID_HEX}\r\nBEGIN\r\n`))
  await server.tick()
  assert.equal(DECODER.decode(client.raw.take()), `OK ${GUID}\r\n`)
  const hello = await driver_call(server, client, 'Hello')
  assert.ok(hello.reply !== null, hello.error?.body?.[0])
  client.serial = 1
  return { client, unique: hello.reply.body[0] }
}

const fd_message = (destination, serial, options = {}) => build_message({
  type: 'method_call',
  serial,
  destination,
  path: '/fds',
  interface: 'org.example.Fds',
  member: 'Pass',
  signature: options.signature ?? 'h',
  body: options.body ?? [0],
  unixFds: options.unixFds ?? 1,
})

await test('an FD travels with its message, is forwarded, and is closed once delivered', async () => {
  const { transport, server } = make_bus()
  const a = await connect_hello(server, transport)
  const b = await connect_hello(server, transport)
  const sent = fd_message(b.unique, next_serial(a.client))
  a.client.raw.send(sent, [71])
  await server.tick()
  const received = take_messages(b.client)
  assert.equal(received.length, 1)
  assert.equal(received[0].fields.sender, a.unique)
  assert.equal(received[0].fields.unixFds, 1)
  assert.deepEqual(received[0].body, [0])
  assert.deepEqual(b.client.raw.take_fds(), [71])
  assert.deepEqual(transport.closed_fds, [71])
})

await test('a slow destination holds the FD until its queue flushes', async () => {
  const { transport, server } = make_bus()
  const a = await connect_hello(server, transport)
  const b = await connect_hello(server, transport)
  b.client.raw.set_writable(false)
  a.client.raw.send(fd_message(b.unique, next_serial(a.client)), [72])
  await server.tick()
  const conn = server.names.resolve_connection(b.unique)
  assert.equal(conn.pending_fds, 1)
  assert.deepEqual(transport.closed_fds, [])
  assert.deepEqual(b.client.raw.take_fds(), [])
  b.client.raw.set_writable(true)
  await server.tick()
  assert.equal(conn.pending_fds, 0)
  assert.deepEqual(transport.closed_fds, [72])
  assert.deepEqual(b.client.raw.take_fds(), [72])
  assert.equal(take_messages(b.client).length, 1)
})

await test('broadcast with FDs sends a reference to every matching receiver', async () => {
  const { transport, server } = make_bus()
  const a = await connect_hello(server, transport)
  const b = await connect_hello(server, transport)
  const c = await connect_hello(server, transport)
  await driver_call(server, b.client, 'AddMatch', 's', ["type='signal',interface='org.example.Fds'"])
  await driver_call(server, c.client, 'AddMatch', 's', ["type='signal',interface='org.example.Fds'"])
  take_messages(b.client)
  take_messages(c.client)
  a.client.raw.send(build_message({
    type: 'signal',
    serial: next_serial(a.client),
    path: '/fds',
    interface: 'org.example.Fds',
    member: 'Changed',
    signature: 'h',
    body: [0],
    unixFds: 1,
  }), [73])
  await server.tick()
  for (const client of [b.client, c.client]) {
    const messages = take_messages(client)
    assert.equal(messages.length, 1)
    assert.equal(messages[0].fields.unixFds, 1)
    assert.deepEqual(client.raw.take_fds(), [73])
  }
  assert.deepEqual(transport.closed_fds, [73])
})

await test('Frames split across chunks keep the FD for the first message, and coalesced frames do not borrow it', async () => {
  const { transport, server } = make_bus()
  const a = await connect_hello(server, transport)
  const b = await connect_hello(server, transport)
  const message = fd_message(b.unique, next_serial(a.client))
  a.client.raw.send(message.subarray(0, 8), [74])
  await server.tick()
  assert.deepEqual(transport.closed_fds, [])
  a.client.raw.send(message.subarray(8))
  await server.tick()
  assert.deepEqual(take_messages(b.client).map((item) => item.fields.unixFds), [1])
  assert.deepEqual(b.client.raw.take_fds(), [74])

  const first = fd_message(b.unique, next_serial(a.client))
  const second = build_message({
    type: 'method_call',
    serial: next_serial(a.client),
    destination: b.unique,
    path: '/fds',
    interface: 'org.example.Fds',
    member: 'Plain',
  })
  a.client.raw.send(concat([first, second]), [75])
  await server.tick()
  const received = take_messages(b.client)
  assert.equal(received.length, 2)
  assert.equal(received[0].fields.member, 'Pass')
  assert.equal(received[1].fields.member, 'Plain')
  assert.equal(received[1].fields.unixFds, undefined)
  assert.deepEqual(b.client.raw.take_fds(), [75])
  assert.deepEqual(transport.closed_fds, [74, 75])
})

await test('FD mismatches, out-of-range h indices, and excess FDs close the offender and its FDs', async () => {
  const { transport, server } = make_bus({ max_unix_fds: 1 })
  const good = await connect_hello(server, transport)
  const missing = await connect_hello(server, transport)
  missing.client.raw.send(fd_message(good.unique, next_serial(missing.client)))
  await server.tick()
  assert.equal(missing.client.raw.closed, true)

  const stray = await connect_hello(server, transport)
  stray.client.raw.send(build_message({
    type: 'method_call',
    serial: next_serial(stray.client),
    destination: good.unique,
    path: '/fds',
    interface: 'org.example.Fds',
    member: 'Plain',
  }), [76])
  await server.tick()
  assert.equal(stray.client.raw.closed, true)
  assert.ok(transport.closed_fds.includes(76))

  const bad_index = await connect_hello(server, transport)
  bad_index.client.raw.send(fd_message(good.unique, next_serial(bad_index.client), { body: [2], signature: 'h' }), [77])
  await server.tick()
  assert.equal(bad_index.client.raw.closed, true)
  assert.ok(transport.closed_fds.includes(77))

  const variant_index = await connect_hello(server, transport)
  variant_index.client.raw.send(fd_message(good.unique, next_serial(variant_index.client), {
    signature: 'v',
    body: [{ signature: 'h', value: 4 }],
  }), [78])
  await server.tick()
  assert.equal(variant_index.client.raw.closed, true)
  assert.ok(transport.closed_fds.includes(78))

  const too_many = await connect_hello(server, transport)
  too_many.client.raw.send(fd_message(good.unique, next_serial(too_many.client), {
    signature: 'hh',
    body: [0, 1],
    unixFds: 2,
  }), [79, 80])
  await server.tick()
  assert.equal(too_many.client.raw.closed, true)
  assert.ok(transport.closed_fds.includes(79))
  assert.ok(transport.closed_fds.includes(80))

  const reply = await driver_call(server, good.client, 'ListNames')
  assert.ok(reply.reply !== null)
})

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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const connect_raw = async (path) => {
  const link = await open_socket(`unix:path=${path}`, { fds: true })
  assert.ok(!(link instanceof Error), link?.message)
  const authenticated = await authenticate(link, { unix_fd: true, timeout: 2000 })
  assert.ok(!(authenticated instanceof Error), authenticated?.message)
  assert.equal(authenticated.unix_fd, true)
  return { link, framer: create_framer(), messages: [], unique: null }
}

const read_raw = async (state, predicate, timeout = 2000) => {
  const deadline = Date.now() + timeout
  for (;;) {
    const index = state.messages.findIndex(predicate)
    if (index >= 0) return state.messages.splice(index, 1)[0]
    const bytes = state.link.take()
    if (bytes.length > 0) {
      const pushed = state.framer.push(bytes)
      assert.equal(pushed.error, null, pushed.error?.message)
      for (const frame of pushed.frames) {
        const message = parse_message(frame)
        assert.ok(!(message instanceof Error), message?.message)
        state.messages.push(message)
      }
      continue
    }
    if (Date.now() >= deadline) return null
    await state.link.pump_readable()
    await sleep(2)
  }
}

const raw_hello = async (state) => {
  const sent = await state.link.send(build_message({
    type: 'method_call',
    serial: 1,
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: DRIVER_INTERFACE,
    member: 'Hello',
  }))
  assert.ok(!(sent instanceof Error), sent?.message)
  const reply = await read_raw(state, (message) => message.type === 'method_return' && message.fields.replySerial === 1)
  assert.ok(reply !== null)
  state.unique = reply.body[0]
}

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
        const sent = await a.link.send(build_message({
          type: 'method_call',
          serial: 2,
          destination: b.unique,
          path: '/fd',
          interface: 'org.example.Fd',
          member: 'Pass',
          signature: 'h',
          body: [0],
          unixFds: 1,
        }), [memfd])
        assert.ok(!(sent instanceof Error), sent?.message)
        const received = await read_raw(b, (message) => message.type === 'method_call' && message.fields.member === 'Pass')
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
