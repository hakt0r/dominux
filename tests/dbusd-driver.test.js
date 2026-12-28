import { assert, test } from 'test:runner'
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
  return result.frames.map((frame) => parse_message_frame(frame))
}

const parse_message_frame = (frame) => {
  const message = parse_message(frame)
  assert.ok(!(message instanceof Error), message?.message)
  return message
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

const connect_hello = async (server, transport) => {
  const client = make_client(transport)
  client.raw.send(bytes_of(`\0AUTH EXTERNAL ${hex_of(String(UID))}\r\nBEGIN\r\n`))
  await server.tick()
  assert.equal(DECODER.decode(client.raw.take()), `OK ${GUID}\r\n`)
  const hello = await send_call(server, client, {
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: DRIVER_INTERFACE,
    member: 'Hello',
  })
  assert.ok(hello.reply !== null)
  return { client, unique: hello.reply.body[0] }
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

await test('driver name ownership, lookup, listing and GetId', async () => {
  const { transport, server } = make_bus()
  const a = await connect_hello(server, transport)
  const b = await connect_hello(server, transport)
  const c = await connect_hello(server, transport)
  const request = await driver_call(server, a.client, 'RequestName', 'su', ['org.example.Svc', 0])
  assert.deepEqual(request.reply.body, [1])
  assert.equal(request.messages[0].type, 'signal')
  assert.equal(request.messages[0].fields.member, 'NameAcquired')
  assert.deepEqual(request.messages[0].body, ['org.example.Svc'])
  assert.equal(request.messages[1], request.reply)
  const owner = await driver_call(server, b.client, 'GetNameOwner', 's', ['org.example.Svc'])
  assert.equal(owner.reply.body[0], ':1.1')
  const has = await driver_call(server, b.client, 'NameHasOwner', 's', ['org.example.Svc'])
  assert.deepEqual(has.reply.body, [true])
  const missing = await driver_call(server, b.client, 'NameHasOwner', 's', ['org.example.None'])
  assert.deepEqual(missing.reply.body, [false])
  const no_owner = await driver_call(server, b.client, 'GetNameOwner', 's', ['org.example.None'])
  assert.equal(no_owner.error.fields.errorName, 'org.freedesktop.DBus.Error.NameHasNoOwner')
  const listed = await driver_call(server, b.client, 'ListNames')
  assert.ok(listed.reply.body[0].includes('org.example.Svc'))
  const id = await driver_call(server, b.client, 'GetId')
  assert.deepEqual(id.reply.body, [GUID])
  const queued = await driver_call(server, b.client, 'RequestName', 'su', ['org.example.Svc', 0])
  assert.deepEqual(queued.reply.body, [2])
  const exists = await driver_call(server, c.client, 'RequestName', 'su', ['org.example.Svc', 4])
  assert.deepEqual(exists.reply.body, [3])
  const not_owner = await driver_call(server, b.client, 'ReleaseName', 's', ['org.example.Svc'])
  assert.deepEqual(not_owner.reply.body, [3])
  const absent = await driver_call(server, b.client, 'ReleaseName', 's', ['org.example.None'])
  assert.deepEqual(absent.reply.body, [2])
  const released = await driver_call(server, a.client, 'ReleaseName', 's', ['org.example.Svc'])
  assert.deepEqual(released.reply.body, [1])
  const gone = await driver_call(server, b.client, 'NameHasOwner', 's', ['org.example.Svc'])
  assert.deepEqual(gone.reply.body, [false])
  const invalid = await driver_call(server, a.client, 'RequestName', 'su', ['not valid', 0])
  assert.equal(invalid.error.fields.errorName, 'org.freedesktop.DBus.Error.InvalidArgs')
  const unique_name = await driver_call(server, a.client, 'RequestName', 'su', [':1.9', 0])
  assert.equal(unique_name.error.fields.errorName, 'org.freedesktop.DBus.Error.InvalidArgs')
  const bad_sig = await driver_call(server, a.client, 'GetNameOwner', 'i', [1])
  assert.equal(bad_sig.error.fields.errorName, 'org.freedesktop.DBus.Error.InvalidArgs')
  const driver_owner = await driver_call(server, b.client, 'GetNameOwner', 's', [DRIVER_NAME])
  assert.equal(driver_owner.reply.body[0], DRIVER_NAME)
})

await test('driver protected name and match rule errors', async () => {
  const { transport, server } = make_bus()
  const a = await connect_hello(server, transport)
  const protected_name = await driver_call(server, a.client, 'RequestName', 'su', [DRIVER_NAME, 0])
  assert.equal(protected_name.error.fields.errorName, 'org.freedesktop.DBus.Error.AccessDenied')
  const invalid = await driver_call(server, a.client, 'AddMatch', 's', ["type='nope'"])
  assert.equal(invalid.error.fields.errorName, 'org.freedesktop.DBus.Error.MatchRuleInvalid')
  const valid = await driver_call(server, a.client, 'AddMatch', 's', ["type='signal',interface='org.example.Iface'"])
  assert.ok(valid.reply !== null)
  const missing = await driver_call(server, a.client, 'RemoveMatch', 's', ["interface='org.example.Other'"])
  assert.equal(missing.error.fields.errorName, 'org.freedesktop.DBus.Error.MatchRuleNotFound')
  const invalid_remove = await driver_call(server, a.client, 'RemoveMatch', 's', ["type='nope'"])
  assert.equal(invalid_remove.error.fields.errorName, 'org.freedesktop.DBus.Error.MatchRuleInvalid')
})

await test('Introspectable, Properties, Peer and driver errors are minimal but complete', async () => {
  const machine_id = '11111111111111111111111111111111'
  const { transport, server } = make_bus({ machine_id })
  const a = await connect_hello(server, transport)
  const introspect = await send_call(server, a.client, {
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: INTROSPECTABLE_INTERFACE,
    member: 'Introspect',
  })
  assert.match(introspect.reply.body[0], /<node>/)
  assert.match(introspect.reply.body[0], /org\.freedesktop\.DBus/)
  const feature = await send_call(server, a.client, {
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: PROPERTIES_INTERFACE,
    member: 'Get',
    signature: 'ss',
    body: [DRIVER_INTERFACE, 'Features'],
  })
  assert.equal(feature.reply.body[0].signature, 'as')
  assert.ok(Array.isArray(feature.reply.body[0].value))
  const all = await send_call(server, a.client, {
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: PROPERTIES_INTERFACE,
    member: 'GetAll',
    signature: 's',
    body: [DRIVER_INTERFACE],
  })
  assert.ok(all.reply.body[0] instanceof Map)
  assert.ok(all.reply.body[0].has('Features'))
  assert.ok(all.reply.body[0].has('Interfaces'))
  const set = await send_call(server, a.client, {
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: PROPERTIES_INTERFACE,
    member: 'Set',
    signature: 'ssv',
    body: [DRIVER_INTERFACE, 'Features', { signature: 'as', value: [] }],
  })
  assert.equal(set.error.fields.errorName, 'org.freedesktop.DBus.Error.PropertyReadOnly')
  const unknown_property = await send_call(server, a.client, {
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: PROPERTIES_INTERFACE,
    member: 'Get',
    signature: 'ss',
    body: [DRIVER_INTERFACE, 'Nope'],
  })
  assert.equal(unknown_property.error.fields.errorName, 'org.freedesktop.DBus.Error.UnknownProperty')
  const unknown_interface = await send_call(server, a.client, {
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: PROPERTIES_INTERFACE,
    member: 'Get',
    signature: 'ss',
    body: ['org.example.Nope', 'Features'],
  })
  assert.equal(unknown_interface.error.fields.errorName, 'org.freedesktop.DBus.Error.UnknownInterface')
  const ping = await send_call(server, a.client, {
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: PEER_INTERFACE,
    member: 'Ping',
  })
  assert.deepEqual(ping.reply.body, [])
  const machine = await send_call(server, a.client, {
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: PEER_INTERFACE,
    member: 'GetMachineId',
  })
  assert.deepEqual(machine.reply.body, [machine_id])
  const wrong_path = await send_call(server, a.client, {
    destination: DRIVER_NAME,
    path: '/wrong',
    interface: DRIVER_INTERFACE,
    member: 'ListNames',
  })
  assert.equal(wrong_path.error.fields.errorName, 'org.freedesktop.DBus.Error.UnknownObject')
  const unknown_member = await driver_call(server, a.client, 'Nope')
  assert.equal(unknown_member.error.fields.errorName, 'org.freedesktop.DBus.Error.UnknownMethod')
  const unknown_iface = await send_call(server, a.client, {
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: 'org.example.Unknown',
    member: 'ListNames',
  })
  assert.equal(unknown_iface.error.fields.errorName, 'org.freedesktop.DBus.Error.UnknownMethod')
  const wrong_sig = await driver_call(server, a.client, 'ListNames', 's', ['x'])
  assert.equal(wrong_sig.error.fields.errorName, 'org.freedesktop.DBus.Error.InvalidArgs')
})

await test('queued owners, connection credentials, activation environment and admin methods', async () => {
  const { transport, server } = make_bus()
  const a = await connect_hello(server, transport)
  const b = await connect_hello(server, transport)
  const c = await connect_hello(server, transport)
  assert.deepEqual((await driver_call(server, a.client, 'RequestName', 'su', ['org.example.Queue', 0])).reply.body, [1])
  assert.deepEqual((await driver_call(server, b.client, 'RequestName', 'su', ['org.example.Queue', 0])).reply.body, [2])
  assert.deepEqual((await driver_call(server, c.client, 'RequestName', 'su', ['org.example.Queue', 0])).reply.body, [2])
  const owners = await driver_call(server, a.client, 'ListQueuedOwners', 's', ['org.example.Queue'])
  assert.deepEqual(owners.reply.body[0], [a.unique, b.unique, c.unique])
  const no_owners = await driver_call(server, a.client, 'ListQueuedOwners', 's', ['org.example.None'])
  assert.equal(no_owners.error.fields.errorName, 'org.freedesktop.DBus.Error.NameHasNoOwner')
  const bad_owners = await driver_call(server, a.client, 'ListQueuedOwners', 's', ['not valid'])
  assert.equal(bad_owners.error.fields.errorName, 'org.freedesktop.DBus.Error.InvalidArgs')

  const uid = await driver_call(server, b.client, 'GetConnectionUnixUser', 's', ['org.example.Queue'])
  assert.deepEqual(uid.reply.body, [UID])
  const pid = await driver_call(server, b.client, 'GetConnectionUnixProcessID', 's', [a.unique])
  assert.deepEqual(pid.reply.body, [42])
  const credentials = await driver_call(server, b.client, 'GetConnectionCredentials', 's', [a.unique])
  const map = credentials.reply.body[0]
  assert.deepEqual(map.get('UnixUserID'), { signature: 'u', value: UID })
  assert.deepEqual(map.get('ProcessID'), { signature: 'u', value: 42 })
  assert.deepEqual(map.get('UnixGroupID'), { signature: 'u', value: 1000 })
  const driver_credentials = await driver_call(server, b.client, 'GetConnectionCredentials', 's', [DRIVER_NAME])
  assert.ok(driver_credentials.reply.body[0].has('UnixUserID'))
  const audit = await driver_call(server, b.client, 'GetAdtAuditSessionData', 's', [a.unique])
  assert.equal(audit.reply.body[0].length, 0)
  const selinux = await driver_call(server, b.client, 'GetConnectionSELinuxSecurityContext', 's', [a.unique])
  assert.equal(selinux.reply.body[0].length, 0)
  const missing = await driver_call(server, b.client, 'GetConnectionUnixUser', 's', ['org.example.None'])
  assert.equal(missing.error.fields.errorName, 'org.freedesktop.DBus.Error.NameHasNoOwner')
  const invalid_user = await driver_call(server, b.client, 'GetConnectionUnixUser', 's', ['not valid'])
  assert.equal(invalid_user.error.fields.errorName, 'org.freedesktop.DBus.Error.InvalidArgs')

  const env_reply = await driver_call(server, b.client, 'UpdateActivationEnvironment', 'a{ss}', [
    new Map([['FOO', 'bar']]),
  ])
  assert.ok(env_reply.reply !== null, env_reply.error?.body?.[0])
  assert.equal(server.activation_env.get('FOO'), 'bar')
  const bad_env = await driver_call(server, b.client, 'UpdateActivationEnvironment', 's', ['nope'])
  assert.equal(bad_env.error.fields.errorName, 'org.freedesktop.DBus.Error.InvalidArgs')
  const empty = await driver_call(server, b.client, 'UpdateActivationEnvironment', 'a{ss}', [new Map()])
  assert.ok(empty.reply !== null)

  const activatable = await driver_call(server, b.client, 'ListActivatableNames')
  assert.deepEqual(activatable.reply.body, [[]])
  const unknown_start = await driver_call(server, b.client, 'StartServiceByName', 'su', ['org.example.None', 0])
  assert.equal(unknown_start.error.fields.errorName, 'org.freedesktop.DBus.Error.ServiceUnknown')
  const already = await driver_call(server, b.client, 'StartServiceByName', 'su', ['org.example.Queue', 0])
  assert.deepEqual(already.reply.body, [2])
  const bad_start = await driver_call(server, b.client, 'StartServiceByName', 's', ['org.example.Queue'])
  assert.equal(bad_start.error.fields.errorName, 'org.freedesktop.DBus.Error.InvalidArgs')

  b.client.raw.send(build_message({
    type: 'method_call',
    serial: next_serial(b.client),
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: DRIVER_INTERFACE,
    member: 'ReloadConfig',
  }))
  await server.tick()
  await Promise.resolve()
  await server.tick()
  const reloaded = take_messages(b.client).find((message) => message.type === 'method_return')
  assert.ok(reloaded !== undefined)
  const introspect = await send_call(server, a.client, {
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: INTROSPECTABLE_INTERFACE,
    member: 'Introspect',
  })
  assert.match(introspect.reply.body[0], /BecomeMonitor/)
  assert.match(introspect.reply.body[0], /GetConnectionCredentials/)
  assert.match(introspect.reply.body[0], /StartServiceByName/)
  const bad_monitor = await send_call(server, a.client, {
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: 'org.freedesktop.DBus.Monitoring',
    member: 'Nope',
  })
  assert.equal(bad_monitor.error.fields.errorName, 'org.freedesktop.DBus.Error.UnknownMethod')
})
