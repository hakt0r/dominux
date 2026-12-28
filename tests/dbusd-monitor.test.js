import { assert, test } from 'test:runner'
import { build_message, parse_message } from '../src/dbus/message.js'
import { create_framer } from '../src/dbusd/framing.js'
import { create_loopback_transport } from '../src/dbusd/loopback.js'
import { create_server } from '../src/dbusd/server.js'
import { DRIVER_INTERFACE, DRIVER_NAME, DRIVER_PATH, MONITORING_INTERFACE } from '../src/dbusd/errors.js'

const ENCODER = new TextEncoder()
const DECODER = new TextDecoder()
const GUID = '0123456789abcdef0123456789abcdef'
const UID = 1000
const UID_HEX = '31303030'

const bytes_of = (text) => ENCODER.encode(text)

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
  const message = build_message({ type: 'method_call', serial, ...fields })
  client.raw.send(message)
  await server.tick()
  return {
    serial,
    messages: take_messages(client),
  }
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
  const messages = take_messages(client)
  return {
    reply: messages.find((item) => item.type === 'method_return' && item.fields.replySerial === serial) ?? null,
    error: messages.find((item) => item.type === 'error' && item.fields.replySerial === serial) ?? null,
    messages,
  }
}

const connect_hello = async (server, transport) => {
  const client = make_client(transport)
  client.raw.send(bytes_of(`\0AUTH EXTERNAL ${UID_HEX}\r\nBEGIN\r\n`))
  await server.tick()
  assert.equal(DECODER.decode(client.raw.take()), `OK ${GUID}\r\n`)
  const hello = await send_call(server, client, {
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: DRIVER_INTERFACE,
    member: 'Hello',
  })
  const reply = hello.messages.find((message) => message.type === 'method_return')
  assert.ok(reply !== undefined)
  client.serial = 1
  return { client, unique: reply.body[0] }
}

const become_monitor = async (server, client, rules = [], flags = 0) => {
  const serial = next_serial(client)
  client.raw.send(build_message({
    type: 'method_call',
    serial,
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: MONITORING_INTERFACE,
    member: 'BecomeMonitor',
    signature: 'asu',
    body: [rules, flags],
  }))
  await server.tick()
  const messages = take_messages(client)
  return {
    messages,
    reply: messages.find((message) => message.type === 'method_return' && message.fields.replySerial === serial) ??
      null,
    error: messages.find((message) => message.type === 'error' && message.fields.replySerial === serial) ?? null,
  }
}

const emit_signal = async (server, client, fields = {}) => {
  client.raw.send(build_message({
    type: 'signal',
    serial: next_serial(client),
    path: '/org/example/Thing',
    interface: 'org.example.Iface',
    member: 'Changed',
    signature: 's',
    body: ['payload'],
    ...fields,
  }))
  await server.tick()
}

await test('BecomeMonitor clears names and matches, receives copies, and cannot send', async () => {
  const { transport, server } = make_bus()
  const monitor = await connect_hello(server, transport)
  await driver_call(server, monitor.client, 'AddMatch', 's', ["type='signal'"])
  await driver_call(server, monitor.client, 'RequestName', 'su', ['org.example.Monitor', 0])
  take_messages(monitor.client)
  const entered = await become_monitor(server, monitor.client)
  assert.ok(entered.reply !== null, entered.error?.body?.[0])
  assert.equal(entered.messages.length, 1)
  const a = await connect_hello(server, transport)
  const b = await connect_hello(server, transport)
  const listed = await driver_call(server, a.client, 'ListNames')
  assert.ok(!listed.reply.body[0].includes(monitor.unique))
  assert.ok(!listed.reply.body[0].includes('org.example.Monitor'))
  take_messages(monitor.client)

  const call_serial = next_serial(a.client)
  a.client.raw.send(build_message({
    type: 'method_call',
    serial: call_serial,
    destination: b.unique,
    path: '/echo',
    interface: 'org.example.Echo',
    member: 'Echo',
    signature: 's',
    body: ['hello'],
  }))
  await server.tick()
  take_messages(b.client)
  b.client.raw.send(build_message({
    type: 'method_return',
    serial: next_serial(b.client),
    destination: a.unique,
    replySerial: call_serial,
    signature: 's',
    body: ['echo:hello'],
  }))
  await server.tick()
  take_messages(a.client)
  await emit_signal(server, a.client)
  const c = await connect_hello(server, transport)
  take_messages(c.client)
  const seen = take_messages(monitor.client)
  const observed_call = seen.find((message) => message.type === 'method_call' && message.fields.member === 'Echo')
  assert.ok(observed_call !== undefined)
  assert.equal(observed_call.fields.sender, a.unique)
  assert.equal(observed_call.fields.destination, b.unique)
  assert.deepEqual(observed_call.body, ['hello'])
  const observed_reply = seen.find((message) =>
    message.type === 'method_return' && message.fields.replySerial === call_serial
  )
  assert.ok(observed_reply !== undefined)
  assert.equal(observed_reply.fields.sender, b.unique)
  assert.deepEqual(observed_reply.body, ['echo:hello'])
  const observed_signal = seen.find((message) => message.type === 'signal' && message.fields.member === 'Changed')
  assert.ok(observed_signal !== undefined)
  assert.equal(observed_signal.fields.sender, a.unique)
  const owner_changed = seen.find((message) =>
    message.fields.member === 'NameOwnerChanged' && message.body[0] === c.unique
  )
  assert.ok(owner_changed !== undefined)

  monitor.client.raw.send(build_message({
    type: 'method_call',
    serial: 999,
    destination: b.unique,
    path: '/echo',
    interface: 'org.example.Echo',
    member: 'Echo',
  }))
  await server.tick()
  assert.equal(monitor.client.raw.closed, true)
  assert.equal(take_messages(b.client).length, 0)
})

await test('a monitor rule filters copied messages and BecomeMonitor validates arguments', async () => {
  const { transport, server } = make_bus()
  const monitor = await connect_hello(server, transport)
  const bad_flags = await become_monitor(server, monitor.client, [], 1)
  assert.equal(bad_flags.error.fields.errorName, 'org.freedesktop.DBus.Error.InvalidArgs')
  const bad_rule = await become_monitor(server, monitor.client, ["type='nope'"])
  assert.equal(bad_rule.error.fields.errorName, 'org.freedesktop.DBus.Error.MatchRuleInvalid')
  const entered = await become_monitor(server, monitor.client, ["type='signal',interface='org.example.Iface'"])
  assert.ok(entered.reply !== null)
  const a = await connect_hello(server, transport)
  const b = await connect_hello(server, transport)
  take_messages(monitor.client)
  await send_call(server, a.client, {
    destination: b.unique,
    path: '/echo',
    interface: 'org.example.Echo',
    member: 'Echo',
  })
  take_messages(b.client)
  await emit_signal(server, a.client, { interface: 'org.example.Other' })
  await emit_signal(server, a.client, { interface: 'org.example.Iface' })
  const seen = take_messages(monitor.client)
  assert.equal(seen.length, 1)
  assert.equal(seen[0].fields.interface, 'org.example.Iface')
  assert.equal(seen[0].fields.sender, a.unique)
})

await test('eavesdrop match rules receive unicast traffic and normal rules do not', async () => {
  const { transport, server } = make_bus()
  const a = await connect_hello(server, transport)
  const b = await connect_hello(server, transport)
  const listener = await connect_hello(server, transport)
  const snoop = await connect_hello(server, transport)
  await driver_call(server, listener.client, 'AddMatch', 's', ["type='method_call',interface='org.example.Echo'"])
  await driver_call(server, snoop.client, 'AddMatch', 's', [
    "type='method_call',interface='org.example.Echo',eavesdrop='true'",
  ])
  take_messages(listener.client)
  take_messages(snoop.client)
  await send_call(server, a.client, {
    destination: b.unique,
    path: '/echo',
    interface: 'org.example.Echo',
    member: 'Echo',
    signature: 's',
    body: ['secret'],
  })
  assert.equal(take_messages(listener.client).length, 0)
  const snooped = take_messages(snoop.client)
  assert.equal(snooped.length, 1)
  assert.equal(snooped[0].fields.sender, a.unique)
  assert.equal(snooped[0].fields.destination, b.unique)
  assert.deepEqual(snooped[0].body, ['secret'])
  const target = take_messages(b.client)
  assert.equal(target.length, 1)
  assert.deepEqual(target[0].body, ['secret'])
})
