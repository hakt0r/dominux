import { assert, test } from 'test:runner'
import { build_message, parse_message } from '../src/dbus/message.js'
import { create_framer } from '../src/dbusd/framing.js'
import { create_loopback_transport } from '../src/dbusd/loopback.js'
import { create_server } from '../src/dbusd/server.js'
import { DRIVER_INTERFACE, DRIVER_NAME, DRIVER_PATH, ERROR_NAMES } from '../src/dbusd/errors.js'
import { DEFAULT_MAX_QUEUE_BYTES, DEFAULT_MAX_QUEUE_FDS, MAX_UNIX_FDS } from '../src/dbusd/limits.js'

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

await test('connection count is capped and a freed slot accepts the pending client', async () => {
  const { transport, server } = make_bus({ max_connections: 2 })
  const one = make_client(transport)
  const two = make_client(transport)
  const three = make_client(transport)
  await server.tick()
  assert.equal(server.connections.size, 2)
  assert.equal(transport.pending, 1)
  one.raw.close()
  await server.tick()
  assert.equal(server.connections.size, 1)
  await server.tick()
  assert.equal(server.connections.size, 2)
  assert.equal(transport.pending, 0)
  assert.equal(server.stats.accepted, 3)
  assert.equal(server.connections.has(1), false)
  assert.equal(three.raw.connected, true)
  assert.equal(two.raw.connected, true)
  await server.close()
})

await test('match rule limits count distinct rules while duplicates are refcounted', async () => {
  const { transport, server } = make_bus({ max_match_rules: 1 })
  const a = await connect_hello(server, transport)
  const rule = "type='signal',interface='org.example.One'"
  const duplicate = await driver_call(server, a.client, 'AddMatch', 's', [rule])
  assert.ok(duplicate.reply !== null)
  const again = await driver_call(server, a.client, 'AddMatch', 's', [rule])
  assert.ok(again.reply !== null)
  const over = await driver_call(server, a.client, 'AddMatch', 's', ["type='signal',interface='org.example.Two'"])
  assert.equal(over.error.fields.errorName, 'org.freedesktop.DBus.Error.LimitsExceeded')
  const remove_one = await driver_call(server, a.client, 'RemoveMatch', 's', [rule])
  assert.ok(remove_one.reply !== null)
  const still_full = await driver_call(server, a.client, 'AddMatch', 's', ["type='signal',interface='org.example.Two'"])
  assert.equal(still_full.error.fields.errorName, 'org.freedesktop.DBus.Error.LimitsExceeded')
  const remove_two = await driver_call(server, a.client, 'RemoveMatch', 's', [rule])
  assert.ok(remove_two.reply !== null)
  const added = await driver_call(server, a.client, 'AddMatch', 's', ["type='signal',interface='org.example.Two'"])
  assert.ok(added.reply !== null)
  await server.close()
})

await test('default limits are exposed and spec error names are present', () => {
  const { server } = make_bus()
  assert.equal(server.max_unix_fds, MAX_UNIX_FDS)
  assert.equal(server.max_queue_fds, DEFAULT_MAX_QUEUE_FDS)
  assert.equal(server.max_queue_bytes, DEFAULT_MAX_QUEUE_BYTES)
  assert.equal(server.max_message_length <= (1 << 27), true)
  for (
    const name of [
      ERROR_NAMES.ServiceUnknown,
      ERROR_NAMES.NameHasNoOwner,
      ERROR_NAMES.NoReply,
      ERROR_NAMES.AccessDenied,
      ERROR_NAMES.InvalidArgs,
      ERROR_NAMES.UnknownMethod,
      ERROR_NAMES.UnknownObject,
      ERROR_NAMES.MatchRuleInvalid,
      ERROR_NAMES.LimitsExceeded,
      ERROR_NAMES.SpawnExecFailed,
      ERROR_NAMES.SpawnChildExited,
    ]
  ) {
    assert.ok(name.startsWith('org.freedesktop.DBus.Error.'), name)
  }
})
