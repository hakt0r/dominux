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
  a.client.raw.send(
    build_message({
      type: 'signal',
      serial: next_serial(a.client),
      path: '/fds',
      interface: 'org.example.Fds',
      member: 'Changed',
      signature: 'h',
      body: [0],
      unixFds: 1,
    }),
    [73],
  )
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
  stray.client.raw.send(
    build_message({
      type: 'method_call',
      serial: next_serial(stray.client),
      destination: good.unique,
      path: '/fds',
      interface: 'org.example.Fds',
      member: 'Plain',
    }),
    [76],
  )
  await server.tick()
  assert.equal(stray.client.raw.closed, true)
  assert.ok(transport.closed_fds.includes(76))

  const bad_index = await connect_hello(server, transport)
  bad_index.client.raw.send(fd_message(good.unique, next_serial(bad_index.client), { body: [2], signature: 'h' }), [77])
  await server.tick()
  assert.equal(bad_index.client.raw.closed, true)
  assert.ok(transport.closed_fds.includes(77))

  const variant_index = await connect_hello(server, transport)
  variant_index.client.raw.send(
    fd_message(good.unique, next_serial(variant_index.client), {
      signature: 'v',
      body: [{ signature: 'h', value: 4 }],
    }),
    [78],
  )
  await server.tick()
  assert.equal(variant_index.client.raw.closed, true)
  assert.ok(transport.closed_fds.includes(78))

  const too_many = await connect_hello(server, transport)
  too_many.client.raw.send(
    fd_message(good.unique, next_serial(too_many.client), {
      signature: 'hh',
      body: [0, 1],
      unixFds: 2,
    }),
    [79, 80],
  )
  await server.tick()
  assert.equal(too_many.client.raw.closed, true)
  assert.ok(transport.closed_fds.includes(79))
  assert.ok(transport.closed_fds.includes(80))

  const reply = await driver_call(server, good.client, 'ListNames')
  assert.ok(reply.reply !== null)
})
await test('a plain frame coalesced before an FD frame keeps the FD with the later message', async () => {
  const { transport, server } = make_bus()
  const a = await connect_hello(server, transport)
  const b = await connect_hello(server, transport)
  const plain = build_message({
    type: 'method_call',
    serial: next_serial(a.client),
    destination: b.unique,
    path: '/plain',
    interface: 'org.example.Fds',
    member: 'Plain',
  })
  const with_fd = fd_message(b.unique, next_serial(a.client))
  a.client.raw.send(concat([plain, with_fd]), [91])
  await server.tick()
  assert.equal(a.client.raw.closed, false)
  const received = take_messages(b.client)
  assert.equal(received.length, 2)
  assert.equal(received[0].fields.member, 'Plain')
  assert.equal(received[0].fields.unixFds, undefined)
  assert.equal(received[1].fields.member, 'Pass')
  assert.equal(received[1].fields.unixFds, 1)
  assert.deepEqual(b.client.raw.take_fds(), [91])
  assert.deepEqual(transport.closed_fds, [91])
})
await test('coalesced FD frames receive their descriptors in message order', async () => {
  const { transport, server } = make_bus()
  const a = await connect_hello(server, transport)
  const b = await connect_hello(server, transport)
  const first = fd_message(b.unique, next_serial(a.client))
  const second = fd_message(b.unique, next_serial(a.client))
  a.client.raw.send(concat([first, second]), [92, 93])
  await server.tick()
  assert.equal(a.client.raw.closed, false)
  const received = take_messages(b.client)
  assert.equal(received.length, 2)
  assert.deepEqual(received.map((message) => message.fields.unixFds), [1, 1])
  assert.deepEqual(b.client.raw.take_fds(), [92, 93])
  assert.deepEqual(transport.closed_fds, [92, 93])
})
await test('a plain frame plus the start of an FD frame holds the FD until the frame completes', async () => {
  const { transport, server } = make_bus()
  const a = await connect_hello(server, transport)
  const b = await connect_hello(server, transport)
  const plain = build_message({
    type: 'method_call',
    serial: next_serial(a.client),
    destination: b.unique,
    path: '/plain',
    interface: 'org.example.Fds',
    member: 'Plain',
  })
  const with_fd = fd_message(b.unique, next_serial(a.client))
  a.client.raw.send(concat([plain, with_fd.subarray(0, 12)]), [94])
  await server.tick()
  assert.equal(a.client.raw.closed, false)
  assert.deepEqual(take_messages(b.client).map((message) => message.fields.member), ['Plain'])
  assert.deepEqual(transport.closed_fds, [])
  a.client.raw.send(with_fd.subarray(12))
  await server.tick()
  assert.equal(a.client.raw.closed, false)
  assert.deepEqual(take_messages(b.client).map((message) => message.fields.member), ['Pass'])
  assert.deepEqual(b.client.raw.take_fds(), [94])
  assert.deepEqual(transport.closed_fds, [94])
})
