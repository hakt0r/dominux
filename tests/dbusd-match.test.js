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

const make_bus = () => {
  const transport = create_loopback_transport()
  const server = create_server({ transport, guid: GUID })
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
  return take_messages(client).find((message) => message.fields.replySerial === serial) ?? null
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
  const reply = await driver_call(server, client, 'Hello')
  assert.ok(reply !== null && reply.type === 'method_return')
  client.serial = 1
  return { client, unique: reply.body[0] }
}

const emit_signal = (client, fields) =>
  build_message({
    type: 'signal',
    serial: next_serial(client),
    path: '/x',
    interface: 'org.example.Iface',
    member: 'Ping',
    ...fields,
  })

await test('duplicate AddMatch rules are reference counted for RemoveMatch', async () => {
  const { transport, server } = make_bus()
  const a = await connect_hello(server, transport)
  const b = await connect_hello(server, transport)
  const rule = "type='signal',interface='org.example.Iface'"
  await driver_call(server, b.client, 'AddMatch', 's', [rule])
  await driver_call(server, b.client, 'AddMatch', 's', [rule])
  await driver_call(server, b.client, 'RemoveMatch', 's', [rule])
  await server.tick()
  b.client.raw.send(emit_signal(b.client, { body: [] }))
  await server.tick()
  const still_there = take_messages(b.client)
  assert.equal(still_there.filter((message) => message.type === 'signal').length, 1)
  take_messages(a.client)
  await driver_call(server, b.client, 'RemoveMatch', 's', [rule])
  b.client.raw.send(emit_signal(b.client, { body: [] }))
  await server.tick()
  assert.equal(take_messages(b.client).length, 0)
  const missing = await driver_call(server, b.client, 'RemoveMatch', 's', [rule])
  assert.equal(missing.fields.errorName, 'org.freedesktop.DBus.Error.MatchRuleNotFound')
})

await test('signal fanout matches rules and resolves well-known senders at delivery time', async () => {
  const { transport, server } = make_bus()
  const a = await connect_hello(server, transport)
  const b = await connect_hello(server, transport)
  const c = await connect_hello(server, transport)
  await driver_call(server, a.client, 'RequestName', 'su', ['org.example.Svc', 1])
  take_messages(a.client)
  await driver_call(server, b.client, 'AddMatch', 's', [
    "type='signal',sender='org.example.Svc',interface='org.example.Iface',member='Ping'",
  ])
  await driver_call(server, c.client, 'AddMatch', 's', ["type='signal',sender='other.Service'"])
  a.client.raw.send(emit_signal(a.client, { signature: 's', body: ['hi'] }))
  await server.tick()
  const b_signals = take_messages(b.client)
  assert.equal(b_signals.length, 1)
  assert.equal(b_signals[0].type, 'signal')
  assert.equal(b_signals[0].fields.sender, ':1.1')
  assert.equal(b_signals[0].fields.interface, 'org.example.Iface')
  assert.deepEqual(b_signals[0].body, ['hi'])
  assert.equal(take_messages(c.client).length, 0)
  a.client.raw.send(emit_signal(a.client, {
    destination: c.unique,
    signature: 's',
    body: ['direct'],
  }))
  await server.tick()
  assert.equal(take_messages(b.client).length, 0)
  const c_directed = take_messages(c.client)
  assert.equal(c_directed.length, 1)
  assert.equal(c_directed[0].fields.destination, ':1.3')
  assert.equal(c_directed[0].fields.sender, ':1.1')
  assert.deepEqual(c_directed[0].body, ['direct'])
  await driver_call(server, a.client, 'ReleaseName', 's', ['org.example.Svc'])
  take_messages(a.client)
  await driver_call(server, c.client, 'RequestName', 'su', ['org.example.Svc', 0])
  take_messages(c.client)
  a.client.raw.send(emit_signal(a.client, { signature: 's', body: ['old-owner'] }))
  await server.tick()
  assert.equal(take_messages(b.client).length, 0)
  c.client.raw.send(emit_signal(c.client, { signature: 's', body: ['new-owner'] }))
  await server.tick()
  const new_owner_signals = take_messages(b.client)
  assert.equal(new_owner_signals.length, 1)
  assert.equal(new_owner_signals[0].fields.sender, ':1.3')
  assert.deepEqual(new_owner_signals[0].body, ['new-owner'])
})

await test('path_namespace and arg0 match rules filter broadcasts', async () => {
  const { transport, server } = make_bus()
  const a = await connect_hello(server, transport)
  const b = await connect_hello(server, transport)
  await driver_call(server, b.client, 'AddMatch', 's', ["type='signal',path_namespace='/org/example',arg0='go'"])
  a.client.raw.send(build_message({
    type: 'signal',
    serial: next_serial(a.client),
    path: '/org/example/Thing',
    interface: 'org.example.Iface',
    member: 'Ping',
    signature: 's',
    body: ['go'],
  }))
  a.client.raw.send(build_message({
    type: 'signal',
    serial: next_serial(a.client),
    path: '/org/exampleX',
    interface: 'org.example.Iface',
    member: 'Ping',
    signature: 's',
    body: ['go'],
  }))
  await server.tick()
  const received = take_messages(b.client)
  assert.equal(received.length, 1)
  assert.equal(received[0].fields.path, '/org/example/Thing')
})

await test('NameOwnerChanged broadcasts to matching listeners on Hello, RequestName and ReleaseName', async () => {
  const { transport, server } = make_bus()
  const watcher = await connect_hello(server, transport)
  await driver_call(server, watcher.client, 'AddMatch', 's', [
    "type='signal',sender='org.freedesktop.DBus',member='NameOwnerChanged'",
  ])
  take_messages(watcher.client)
  const first = await connect_hello(server, transport)
  const hello_changed = take_messages(watcher.client)
  assert.equal(hello_changed.length, 1)
  assert.equal(hello_changed[0].fields.member, 'NameOwnerChanged')
  assert.deepEqual(hello_changed[0].body, [first.unique, '', first.unique])
  await driver_call(server, first.client, 'RequestName', 'su', ['org.example.Svc', 0])
  take_messages(first.client)
  const requested = take_messages(watcher.client)
  assert.equal(requested.length, 1)
  assert.deepEqual(requested[0].body, ['org.example.Svc', '', first.unique])
  await driver_call(server, first.client, 'ReleaseName', 's', ['org.example.Svc'])
  take_messages(first.client)
  const released = take_messages(watcher.client)
  assert.equal(released.length, 1)
  assert.deepEqual(released[0].body, ['org.example.Svc', first.unique, ''])
  first.client.raw.close()
  await server.tick()
  const disconnected = take_messages(watcher.client)
  assert.equal(disconnected.length, 1)
  assert.deepEqual(disconnected[0].body, [first.unique, first.unique, ''])
})
