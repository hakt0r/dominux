import { assert, test } from 'test:runner'
import { build_message, parse_message } from '../src/dbus/message.js'
import { create_framer } from '../src/dbusd/framing.js'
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

const make_client = (transport, options = {}) => {
  const raw = transport.connect({ peer: { pid: options.pid ?? 42, uid: options.uid ?? UID, gid: 1000 } })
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

const auth_bytes = `\0AUTH EXTERNAL ${UID_HEX}\r\nBEGIN\r\n`

const hello_message = () =>
  build_message({
    type: 'method_call',
    serial: 1,
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: DRIVER_INTERFACE,
    member: 'Hello',
  })

const connect_hello = async (server, transport) => {
  const client = make_client(transport)
  client.raw.send(bytes_of(auth_bytes))
  await server.tick()
  assert.equal(DECODER.decode(client.raw.take()), `OK ${GUID}\r\n`)
  client.raw.send(hello_message())
  await server.tick()
  const messages = take_messages(client)
  const reply = messages.find((message) => message.type === 'method_return')
  assert.ok(reply !== null && reply !== undefined)
  client.serial = 1
  return { client, unique: reply.body[0] }
}

const driver_call = async (server, client, member, signature = '', body = []) => {
  const serial = next_serial(client)
  client.raw.send(build_message({
    type: 'method_call',
    serial,
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: DRIVER_INTERFACE,
    member,
    signature,
    body,
  }))
  await server.tick()
  return take_messages(client).find((message) => message.fields.replySerial === serial)
}

await test('partial authentication, partial frames and partial writes are handled across ticks', async () => {
  const { transport, server } = make_bus()
  const client = make_client(transport)
  client.raw.set_write_limit(5)
  client.raw.send(Uint8Array.from([0]))
  await server.tick()
  assert.equal(DECODER.decode(client.raw.take()), '')
  client.raw.send(bytes_of(`AUTH EXTERNAL ${UID_HEX}\r\n`))
  await server.tick()
  assert.equal(DECODER.decode(client.raw.take()), `OK ${GUID}\r\n`)
  client.raw.send(bytes_of('BEGIN\r\n'))
  await server.tick()
  assert.equal(client.raw.take().length, 0)
  const hello = hello_message()
  client.raw.send(hello.subarray(0, 7))
  await server.tick()
  assert.equal(client.raw.take().length, 0)
  client.raw.send(hello.subarray(7))
  await server.tick()
  const messages = take_messages(client)
  assert.equal(messages[0].type, 'method_return')
  assert.deepEqual(messages[0].body, [':1.1'])
  assert.equal(messages[1].fields.member, 'NameAcquired')
})

await test('coalesced frames in one chunk dispatch in order with correlation', async () => {
  const { transport, server } = make_bus()
  const a = await connect_hello(server, transport)
  const list = build_message({
    type: 'method_call',
    serial: next_serial(a.client),
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: DRIVER_INTERFACE,
    member: 'ListNames',
  })
  const id = build_message({
    type: 'method_call',
    serial: next_serial(a.client),
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: DRIVER_INTERFACE,
    member: 'GetId',
  })
  a.client.raw.send(concat([list, id]))
  await server.tick()
  const messages = take_messages(a.client)
  const id_reply = messages.find((message) => message.fields.replySerial === 3)
  const list_reply = messages.find((message) => message.fields.replySerial === 2)
  assert.equal(id_reply.type, 'method_return')
  assert.deepEqual(id_reply.body, [GUID])
  assert.equal(list_reply.type, 'method_return')
  assert.ok(list_reply.body[0].includes(DRIVER_NAME))
})

await test('binary bytes trailing BEGIN in one chunk are framed immediately', async () => {
  const { transport, server } = make_bus()
  const client = make_client(transport)
  client.raw.send(concat([bytes_of(auth_bytes), hello_message()]))
  await server.tick()
  const raw_out = client.raw.take()
  const auth_line = bytes_of(`OK ${GUID}\r\n`)
  assert.deepEqual(raw_out.subarray(0, auth_line.length), auth_line)
  const frames = create_framer().push(raw_out.subarray(auth_line.length)).frames
  const messages = frames.map((frame) => parse_message(frame))
  assert.equal(messages[0].type, 'method_return')
  assert.deepEqual(messages[0].body, [':1.1'])
})

await test('a slow reader is disconnected at its output cap without blocking others', async () => {
  const sample = build_message({
    type: 'method_call',
    serial: 2,
    destination: ':1.2',
    path: '/x',
    interface: 'org.example.Iface',
    member: 'Ping',
    signature: 's',
    body: ['x'.repeat(200)],
    sender: ':1.1',
  })
  const { transport, server } = make_bus({ max_queue_bytes: sample.length + 8 })
  const a = await connect_hello(server, transport)
  const b = await connect_hello(server, transport)
  b.client.raw.set_writable(false)
  const call = (serial, payload) =>
    build_message({
      type: 'method_call',
      serial,
      flags: 1,
      destination: b.unique,
      path: '/x',
      interface: 'org.example.Iface',
      member: 'Ping',
      signature: 's',
      body: [payload],
    })
  a.client.raw.send(call(next_serial(a.client), 'x'.repeat(200)))
  await server.tick()
  assert.equal(b.client.raw.closed, false)
  a.client.raw.send(call(next_serial(a.client), 'y'.repeat(200)))
  await server.tick()
  assert.equal(b.client.raw.closed, true)
  assert.ok(server.stats.disconnected >= 1)
  const reply = await driver_call(server, a.client, 'ListNames')
  assert.equal(reply.type, 'method_return')
  assert.ok(reply.body[0].includes(a.unique))
})

await test('a pending method call fails with NoReply when its destination disconnects', async () => {
  const { transport, server } = make_bus()
  const a = await connect_hello(server, transport)
  const b = await connect_hello(server, transport)
  const serial = next_serial(a.client)
  a.client.raw.send(build_message({
    type: 'method_call',
    serial,
    destination: b.unique,
    path: '/x',
    interface: 'org.example.Iface',
    member: 'Ping',
  }))
  await server.tick()
  assert.deepEqual(take_messages(b.client).map((message) => message.fields.member), ['Ping'])
  server.disconnect(server.names.resolve_connection(b.unique), 'peer_gone')
  await server.tick()
  const failure = take_messages(a.client).find((message) => message.fields.replySerial === serial)
  assert.ok(failure !== undefined)
  assert.equal(failure.type, 'error')
  assert.equal(failure.fields.errorName, 'org.freedesktop.DBus.Error.NoReply')
  assert.equal(failure.fields.sender, DRIVER_NAME)
})

await test('a replied method call is settled before its destination disconnects', async () => {
  const { transport, server } = make_bus()
  const a = await connect_hello(server, transport)
  const b = await connect_hello(server, transport)
  const serial = next_serial(a.client)
  a.client.raw.send(build_message({
    type: 'method_call',
    serial,
    destination: b.unique,
    path: '/x',
    interface: 'org.example.Iface',
    member: 'Ping',
  }))
  await server.tick()
  const call = take_messages(b.client)[0]
  b.client.raw.send(build_message({
    type: 'method_return',
    serial: next_serial(b.client),
    destination: a.unique,
    replySerial: call.serial,
  }))
  await server.tick()
  assert.equal(take_messages(a.client)[0].type, 'method_return')
  server.disconnect(server.names.resolve_connection(b.unique), 'peer_gone')
  await server.tick()
  assert.deepEqual(take_messages(a.client), [])
})

await test('malformed frames, invalid messages and bad endianness isolate only the bad client', async () => {
  const { transport, server } = make_bus({ max_message_length: 512 })
  const good = await connect_hello(server, transport)
  const bad_framing = make_client(transport)
  bad_framing.raw.send(bytes_of(auth_bytes))
  await server.tick()
  assert.equal(DECODER.decode(bad_framing.raw.take()), `OK ${GUID}\r\n`)
  const bad_header = new Uint8Array(16)
  bad_header[0] = 0x7a
  bad_header[1] = 1
  bad_header[3] = 1
  bad_framing.raw.send(bad_header)
  await server.tick()
  assert.equal(bad_framing.raw.closed, true)
  const bad_message = make_client(transport)
  bad_message.raw.send(bytes_of(auth_bytes))
  await server.tick()
  assert.equal(DECODER.decode(bad_message.raw.take()), `OK ${GUID}\r\n`)
  const missing_fields = new Uint8Array(16)
  missing_fields[0] = 0x6c
  missing_fields[1] = 4
  missing_fields[3] = 1
  new DataView(missing_fields.buffer).setUint32(8, 1, true)
  bad_message.raw.send(missing_fields)
  await server.tick()
  assert.equal(bad_message.raw.closed, true)
  const oversized = make_client(transport)
  oversized.raw.send(bytes_of(auth_bytes))
  await server.tick()
  assert.equal(DECODER.decode(oversized.raw.take()), `OK ${GUID}\r\n`)
  const header = new Uint8Array(16)
  const view = new DataView(header.buffer)
  header[0] = 0x6c
  header[1] = 1
  header[3] = 1
  view.setUint32(4, 1000, true)
  view.setUint32(8, 1, true)
  view.setUint32(12, 0, true)
  oversized.raw.send(header)
  await server.tick()
  assert.equal(oversized.raw.closed, true)
  const reply = await driver_call(server, good.client, 'ListNames')
  assert.equal(reply.type, 'method_return')
  assert.ok(reply.body[0].includes(good.unique))
})

await test('authentication timeout closes idle auth connections using the injected clock', async () => {
  const clock = { value: 1000 }
  const { transport, server } = make_bus({ auth_timeout_ms: 100, now: () => clock.value })
  const slow = make_client(transport)
  await server.tick()
  assert.equal(slow.raw.closed, false)
  clock.value = 1200
  await server.tick()
  assert.equal(slow.raw.closed, true)
  const good = await connect_hello(server, transport)
  assert.equal(good.unique, ':1.1')
})

await test('client EOF disconnects cleanly and releases its names', async () => {
  const { transport, server } = make_bus()
  const a = await connect_hello(server, transport)
  const b = await connect_hello(server, transport)
  const request = await driver_call(server, a.client, 'RequestName', 'su', ['org.example.Svc', 0])
  assert.deepEqual(request.body, [1])
  take_messages(a.client)
  a.client.raw.close()
  await server.tick()
  assert.equal(a.client.raw.closed, true)
  const has = await driver_call(server, b.client, 'NameHasOwner', 's', ['org.example.Svc'])
  assert.deepEqual(has.body, [false])
  const names = await driver_call(server, b.client, 'ListNames')
  assert.ok(!names.body[0].includes(':1.1'))
})
