import { test, assert } from 'test:runner'
import { build_message, parse_message } from '../src/dbus/message.js'
import { create_framer } from '../src/dbusd/framing.js'
import { create_loopback_transport } from '../src/dbusd/loopback.js'
import { create_server } from '../src/dbusd/server.js'
import {
  DRIVER_INTERFACE,
  DRIVER_NAME,
  DRIVER_PATH,
  INTROSPECTABLE_INTERFACE,
  PEER_INTERFACE,
  PROPERTIES_INTERFACE,
} from '../src/dbusd/errors.js'

const ENCODER = new TextEncoder()
const DECODER = new TextDecoder()
const GUID = '0123456789abcdef0123456789abcdef'
const UID = 1000
const UID_HEX = '31303030'

const bytes_of = (text) => ENCODER.encode(text)

const hex_of = (text) => {
  let out = ''
  for (const byte of ENCODER.encode(text)) out += byte.toString(16).padStart(2, '0')
  return out
}

const make_bus = (options = {}) => {
  const transport = create_loopback_transport()
  const server = create_server({ transport, guid: GUID, ...options })
  assert.ok(!(server instanceof Error), server?.message)
  return { transport, server }
}

const make_client = (transport, options = {}) => {
  const connect_options = { peer: options.peer ?? { pid: options.pid ?? 42, uid: options.uid ?? UID, gid: 1000 } }
  if (options.peer_cred !== undefined) connect_options.peer_cred = options.peer_cred
  const raw = transport.connect(connect_options)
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

const authenticate = async (server, client, uid = UID) => {
  client.raw.send(bytes_of(`\0AUTH EXTERNAL ${hex_of(String(uid))}\r\nBEGIN\r\n`))
  await server.tick()
  return DECODER.decode(client.raw.take())
}

const send_bytes = async (server, client, bytes) => {
  client.raw.send(bytes)
  await server.tick()
  return take_messages(client)
}

const send_call = async (server, client, fields) => {
  const serial = fields.serial ?? next_serial(client)
  const message = build_message({ type: 'method_call', serial, ...fields })
  const messages = await send_bytes(server, client, message)
  return {
    serial,
    messages,
    reply: messages.find((item) => item.type === 'method_return' && item.fields.replySerial === serial) ?? null,
    error: messages.find((item) => item.type === 'error' && item.fields.replySerial === serial) ?? null,
  }
}

const connect_hello = async (server, transport, options = {}) => {
  const client = make_client(transport, options)
  const output = await authenticate(server, client, options.uid ?? UID)
  assert.equal(output, `OK ${GUID}\r\n`)
  const hello = await send_call(server, client, {
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: DRIVER_INTERFACE,
    member: 'Hello',
  })
  assert.ok(hello.reply !== null, hello.error?.body?.[0])
  assert.equal(typeof hello.reply.body[0], 'string')
  return { client, unique: hello.reply.body[0], messages: hello.messages }
}

const driver_call = (server, client, member, signature = '', body = [], extra = {}) =>
  send_call(server, client, {
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: DRIVER_INTERFACE,
    member,
    signature,
    body,
    ...extra,
  })

await test('EXTERNAL auth then Hello returns a unique name with reply, NameAcquired ordering', async () => {
  const { transport, server } = make_bus()
  const first = await connect_hello(server, transport)
  assert.equal(first.unique, ':1.1')
  assert.equal(first.messages.length, 2)
  assert.equal(first.messages[0].type, 'method_return')
  assert.deepEqual(first.messages[0].body, [':1.1'])
  assert.equal(first.messages[0].fields.sender, DRIVER_NAME)
  assert.equal(first.messages[0].fields.destination, ':1.1')
  assert.equal(first.messages[1].type, 'signal')
  assert.equal(first.messages[1].fields.member, 'NameAcquired')
  assert.deepEqual(first.messages[1].body, [':1.1'])
  assert.equal(first.messages[1].fields.destination, ':1.1')
  const second = await connect_hello(server, transport)
  assert.equal(second.unique, ':1.2')
  assert.notEqual(first.unique, second.unique)
  const listed = await driver_call(server, first.client, 'ListNames')
  const names = listed.reply.body[0]
  assert.ok(names.includes(DRIVER_NAME))
  assert.ok(names.includes(':1.1'))
  assert.ok(names.includes(':1.2'))
})

await test('EXTERNAL uid mismatch is rejected and a valid retry succeeds', async () => {
  const { transport, server } = make_bus()
  const client = make_client(transport)
  client.raw.send(bytes_of(`\0AUTH EXTERNAL ${hex_of('1001')}\r\n`))
  await server.tick()
  assert.equal(DECODER.decode(client.raw.take()), 'REJECTED EXTERNAL\r\n')
  assert.equal(client.raw.connected, true)
  client.raw.send(bytes_of(`AUTH EXTERNAL ${UID_HEX}\r\nBEGIN\r\n`))
  await server.tick()
  assert.equal(DECODER.decode(client.raw.take()), `OK ${GUID}\r\n`)
  const hello = await send_call(server, client, {
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: DRIVER_INTERFACE,
    member: 'Hello',
  })
  assert.equal(hello.reply.body[0], ':1.1')
})

await test('missing peer credentials reject EXTERNAL and malformed auth closes only that client', async () => {
  const { transport, server } = make_bus()
  const no_cred = make_client(transport, { peer_cred: () => new Error('no peer cred') })
  no_cred.raw.send(bytes_of('\0AUTH EXTERNAL\r\n'))
  await server.tick()
  assert.equal(DECODER.decode(no_cred.raw.take()), 'REJECTED EXTERNAL\r\n')
  assert.equal(no_cred.raw.connected, true)
  no_cred.raw.close()
  await server.tick()
  const bad_nul = make_client(transport)
  bad_nul.raw.send(bytes_of('AUTH EXTERNAL 31303030\r\n'))
  await server.tick()
  assert.equal(bad_nul.raw.closed, true)
  const good = await connect_hello(server, transport)
  assert.equal(good.unique, ':1.1')
})

await test('non-Hello messages before Hello get AccessDenied and close the connection', async () => {
  const { transport, server } = make_bus()
  const client = make_client(transport)
  assert.equal(await authenticate(server, client), `OK ${GUID}\r\n`)
  const denied = await send_call(server, client, {
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: DRIVER_INTERFACE,
    member: 'RequestName',
    signature: 'su',
    body: ['org.example.Early', 0],
  })
  assert.ok(denied.error !== null)
  assert.equal(denied.error.fields.errorName, 'org.freedesktop.DBus.Error.AccessDenied')
  assert.equal(client.raw.closed, true)
  const second = await connect_hello(server, transport)
  const duplicate = await driver_call(server, second.client, 'Hello')
  assert.ok(duplicate.error !== null)
  assert.equal(duplicate.error.fields.errorName, 'org.freedesktop.DBus.Error.Failed')
  assert.equal(second.client.raw.connected, true)
  const listed = await driver_call(server, second.client, 'ListNames')
  assert.ok(listed.reply !== null)
})

await test('two clients exchange calls, replies and errors with sender rewriting', async () => {
  const { transport, server } = make_bus()
  const a = await connect_hello(server, transport)
  const b = await connect_hello(server, transport)
  const echoed = await send_call(server, a.client, {
    destination: b.unique,
    path: '/echo',
    interface: 'org.example.Echo',
    member: 'Echo',
    signature: 's',
    body: ['hi'],
    sender: ':1.99',
    flags: 2,
  })
  assert.equal(echoed.messages.length, 0)
  const received = take_messages(b.client)
  assert.equal(received.length, 1)
  assert.equal(received[0].type, 'method_call')
  assert.equal(received[0].fields.sender, ':1.1')
  assert.equal(received[0].fields.destination, ':1.2')
  assert.equal(received[0].serial, echoed.serial)
  assert.equal(received[0].flags, 2)
  assert.deepEqual(received[0].body, ['hi'])
  const reply_serial = next_serial(b.client)
  const reply = build_message({
    type: 'method_return',
    serial: reply_serial,
    destination: a.unique,
    replySerial: echoed.serial,
    signature: 's',
    body: ['echo:hi'],
  })
  await send_bytes(server, b.client, reply)
  const back = take_messages(a.client)
  assert.equal(back.length, 1)
  assert.equal(back[0].fields.sender, ':1.2')
  assert.equal(back[0].fields.destination, ':1.1')
  assert.equal(back[0].fields.replySerial, echoed.serial)
  assert.deepEqual(back[0].body, ['echo:hi'])
  const missing = await send_call(server, a.client, {
    destination: 'org.example.Missing',
    path: '/x',
    interface: 'org.example.Iface',
    member: 'Call',
  })
  assert.ok(missing.error !== null)
  assert.equal(missing.error.fields.errorName, 'org.freedesktop.DBus.Error.ServiceUnknown')
  assert.match(missing.error.body[0], /org\.example\.Missing/)
  const fail_serial = next_serial(b.client)
  const failure = build_message({
    type: 'error',
    serial: fail_serial,
    destination: a.unique,
    replySerial: echoed.serial,
    errorName: 'org.example.Fail',
    signature: 's',
    body: ['nope'],
  })
  await send_bytes(server, b.client, failure)
  const failed = take_messages(a.client)
  assert.equal(failed.length, 1)
  assert.equal(failed[0].type, 'error')
  assert.equal(failed[0].fields.sender, ':1.2')
  assert.equal(failed[0].fields.errorName, 'org.example.Fail')
  assert.deepEqual(failed[0].body, ['nope'])
})

await test('big-endian forwarding rewrites sender while preserving raw body and flags', async () => {
  const { transport, server } = make_bus()
  const a = await connect_hello(server, transport)
  const b = await connect_hello(server, transport)
  const original = build_message({
    type: 'method_call',
    littleEndian: false,
    serial: 77,
    flags: 4,
    destination: b.unique,
    path: '/be',
    interface: 'org.example.Be',
    member: 'Echo',
    signature: 's',
    body: ['hé'],
    sender: ':1.99',
  })
  const original_parsed = parse_message(original)
  assert.ok(!(original_parsed instanceof Error), original_parsed?.message)
  await send_bytes(server, a.client, original)
  const received = take_messages(b.client)
  assert.equal(received.length, 1)
  assert.equal(received[0].littleEndian, false)
  assert.equal(received[0].fields.sender, ':1.1')
  assert.equal(received[0].serial, 77)
  assert.equal(received[0].flags, 4)
  assert.deepEqual(received[0].body, ['hé'])
  assert.deepEqual(received[0].rawBody, original_parsed.rawBody)
})
