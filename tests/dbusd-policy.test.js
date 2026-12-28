import { assert, test } from 'test:runner'
import { build_message, parse_message } from '../src/dbus/message.js'
import { create_framer } from '../src/dbusd/framing.js'
import { create_loopback_transport } from '../src/dbusd/loopback.js'
import { create_policy, parse_policy_document } from '../src/dbusd/policy.js'
import { create_server } from '../src/dbusd/server.js'
import { DRIVER_INTERFACE, DRIVER_NAME, DRIVER_PATH, MONITORING_INTERFACE } from '../src/dbusd/errors.js'

const ENCODER = new TextEncoder()
const DECODER = new TextDecoder()
const GUID = '0123456789abcdef0123456789abcdef'

const bytes_of = (text) => ENCODER.encode(text)

const hex_of = (text) => {
  let out = ''
  for (const byte of ENCODER.encode(text)) out += byte.toString(16).padStart(2, '0')
  return out
}

const conn = (uid, gid = uid) => ({ peer: { uid, gid, pid: 42 } })

const doc = (rules) => JSON.stringify({ version: 1, rules })

const make_policy = async (files = {}, options = {}) => {
  const state = { files }
  const policy = create_policy({
    scope: 'system',
    dir: '/etc/dominux/bus.d',
    users: options.users,
    groups: options.groups,
    enforce_permissions: options.enforce_permissions,
    stat: options.stat,
    readDir: async () => Object.keys(state.files),
    readFile: async (path) => {
      const name = path.split('/').pop()
      if (!Object.hasOwn(state.files, name)) throw new Error('ENOENT')
      return state.files[name]
    },
  })
  const error = await policy.reload()
  return { policy, error, state }
}

await test('session policy allows every action for any local user', async () => {
  const policy = create_policy({ scope: 'session' })
  assert.equal(await policy.reload(), null)
  const user = conn(1000)
  const call = { type: 'method_call', fields: { destination: 'org.example.Any' } }
  assert.equal(policy.allow_own(user, 'org.example.Any'), true)
  assert.equal(policy.allow_send(user, call, { known_service: false }), true)
  assert.equal(policy.allow_receive(user, call), true)
  assert.equal(policy.allow_eavesdrop(user), true)
  assert.equal(policy.allow_monitor(user), true)
  assert.equal(policy.allow_update_environment(user), true)
  assert.equal(policy.allow_reload(user), true)
  assert.equal(policy.allow_start_service(user, 'org.example.Any'), true)
})

await test('system defaults allow driver, replies, signals and receives but deny unknown calls and privileged actions', async () => {
  const { policy, error } = await make_policy()
  assert.equal(error, null)
  const user = conn(1000)
  const root = conn(0)
  const call = { type: 'method_call', fields: { destination: 'org.example.Unknown' } }
  const driver = { type: 'method_call', fields: { destination: DRIVER_NAME } }
  const signal = { type: 'signal', fields: {} }
  const reply = { type: 'method_return', fields: {} }
  assert.equal(policy.allow_own(user, 'org.example.Any'), false)
  assert.equal(policy.allow_own(root, 'org.example.Any'), true)
  assert.equal(policy.allow_send(user, call, { known_service: false }), false)
  assert.equal(policy.allow_send(user, call, { known_service: true }), true)
  assert.equal(policy.allow_send(user, driver, { known_service: false }), true)
  assert.equal(policy.allow_send(user, signal, { known_service: false }), true)
  assert.equal(policy.allow_send(user, reply, { known_service: false }), true)
  assert.equal(policy.allow_send(root, call, { known_service: false }), false)
  assert.equal(policy.allow_receive(user, call), true)
  assert.equal(policy.allow_eavesdrop(user), false)
  assert.equal(policy.allow_monitor(user), false)
  assert.equal(policy.allow_update_environment(user), false)
  assert.equal(policy.allow_reload(user), false)
  assert.equal(policy.allow_eavesdrop(root), true)
  assert.equal(policy.allow_monitor(root), true)
  assert.equal(policy.allow_update_environment(root), true)
  assert.equal(policy.allow_reload(root), true)
})

await test('rules match users, groups, own, send fields, receive types, eavesdrop and specificity', async () => {
  const rules = [
    { effect: 'allow', user: 'alice', own: 'org.alice.Svc' },
    { effect: 'deny', user: '*', own: '*' },
    { effect: 'allow', user: 'alice', ownPrefix: 'org.alice' },
    { effect: 'allow', user: 'alice', own: 'org.equal.Svc' },
    { effect: 'deny', user: 'alice', own: 'org.equal.Svc' },
    { effect: 'allow', user: 'alice', sendDestinationPrefix: 'org.alice' },
    {
      effect: 'allow',
      user: 'alice',
      sendDestination: 'org.example.Exact',
      sendInterface: 'org.example.*',
      sendMember: 'Do*',
      sendType: 'method_call',
    },
    { effect: 'deny', user: 'alice', receiveType: 'signal' },
    { effect: 'allow', user: 'alice', eavesdrop: true },
    { effect: 'allow', user: 'bob' },
    { effect: 'allow', group: 'staff', own: 'org.staff.Svc' },
  ]
  const { policy, error } = await make_policy(
    { '10-test.json': doc(rules) },
    { users: { 1000: 'alice', 1001: 'bob', 1002: 'carol' }, groups: { 1000: 'staff' } },
  )
  assert.equal(error, null)
  const alice = conn(1000, 2000)
  assert.equal(policy.allow_own(alice, 'org.alice.Svc'), true)
  assert.equal(policy.allow_own(alice, 'org.alice.Other'), true)
  assert.equal(policy.allow_own(alice, 'org.equal.Svc'), false)
  assert.equal(policy.allow_own(alice, 'org.other.Svc'), false)
  const send_exact = {
    type: 'method_call',
    fields: { destination: 'org.example.Exact', interface: 'org.example.Thing', member: 'DoIt' },
  }
  assert.equal(policy.allow_send(alice, send_exact, { known_service: false }), true)
  const wrong_interface = { ...send_exact, fields: { ...send_exact.fields, interface: 'org.other.Thing' } }
  assert.equal(policy.allow_send(alice, wrong_interface, { known_service: false }), false)
  const prefix_send = { type: 'method_call', fields: { destination: 'org.alice.Target' } }
  assert.equal(policy.allow_send(alice, prefix_send, { known_service: false }), true)
  assert.equal(
    policy.allow_send(alice, { type: 'signal', fields: { destination: 'org.example.X' } }, { known_service: false }),
    true,
  )
  assert.equal(policy.allow_receive(alice, { type: 'signal', fields: {} }), false)
  assert.equal(policy.allow_receive(alice, { type: 'method_call', fields: {} }), true)
  assert.equal(policy.allow_eavesdrop(alice), true)
  assert.equal(policy.allow_monitor(alice), true)
  const bob = conn(1001, 2000)
  assert.equal(policy.allow_own(bob, 'org.other.Svc'), true)
  assert.equal(
    policy.allow_send(bob, { type: 'method_call', fields: { destination: 'org.other.X' } }, { known_service: false }),
    true,
  )
  assert.equal(policy.allow_update_environment(bob), true)
  assert.equal(policy.allow_reload(bob), true)
  const carol = conn(1002, 2000)
  assert.equal(policy.allow_own(carol, 'org.staff.Svc'), false)
  const staff = conn(1002, 1000)
  assert.equal(policy.allow_own(staff, 'org.staff.Svc'), true)
  assert.equal(policy.allow_own(staff, 'org.staff.Other'), false)
})

await test('malformed policies are rejected and reload keeps the previous valid rules', async () => {
  const rejected = (text) => {
    const result = parse_policy_document(text)
    return result.ok === false && result.error instanceof Error
  }
  assert.equal(rejected('{'), true)
  assert.equal(rejected(JSON.stringify({ version: 2, rules: [] })), true)
  assert.equal(rejected(JSON.stringify({ version: 1, rules: {} })), true)
  assert.equal(rejected(JSON.stringify({ version: 1, rules: [], extra: true })), true)
  assert.equal(rejected(doc([{ effect: 'allow', unknown: 'x' }])), true)
  assert.equal(rejected(doc([{ effect: 'maybe' }])), true)
  assert.equal(rejected(doc([{ effect: 'allow', eavesdrop: 'true' }])), true)
  assert.equal(rejected(doc([{ effect: 'allow', sendType: 'bogus' }])), true)
  assert.equal(rejected(doc([{ effect: 'allow', own: 'not valid' }])), true)

  const { policy, state } = await make_policy({
    '10.json': doc([{ effect: 'allow', user: 'alice', own: 'org.one.Svc' }]),
  }, { users: { 1000: 'alice' } })
  const alice = conn(1000)
  assert.equal(policy.allow_own(alice, 'org.one.Svc'), true)
  state.files['10.json'] = '{'
  const failed = await policy.reload()
  assert.ok(failed instanceof Error)
  assert.equal(policy.allow_own(alice, 'org.one.Svc'), true)
  assert.ok(policy.errors.length > 0)
  state.files['10.json'] = doc([{ effect: 'deny', user: 'alice', own: 'org.one.Svc' }])
  assert.equal(await policy.reload(), null)
  assert.equal(policy.allow_own(alice, 'org.one.Svc'), false)
})

await test('permission enforcement rejects symlinks and group/world writable policy files', async () => {
  const stat_of = (info) => async () => info
  const base = { '10.json': doc([{ effect: 'allow', user: 'alice', own: 'org.one.Svc' }]) }
  const make = (info) =>
    create_policy({
      scope: 'system',
      dir: '/etc/dominux/bus.d',
      enforce_permissions: true,
      users: { 1000: 'alice' },
      stat: stat_of(info),
      readDir: async () => Object.keys(base),
      readFile: async (path) => base[path.split('/').pop()],
    })
  const symlink = make({ is_file: true, is_symlink: true, mode: 0o100644 })
  assert.ok(await symlink.reload() instanceof Error)
  const world_writable = make({ is_file: true, is_symlink: false, mode: 0o100666 })
  assert.ok(await world_writable.reload() instanceof Error)
  const group_writable = make({ is_file: true, is_symlink: false, mode: 0o100664 })
  assert.ok(await group_writable.reload() instanceof Error)
  const good = make({ is_file: true, is_symlink: false, mode: 0o100644 })
  assert.equal(await good.reload(), null)
  assert.equal(good.allow_own(conn(1000), 'org.one.Svc'), true)
})

const make_client = (transport, uid) => {
  const raw = transport.connect({ peer: { pid: 42, uid, gid: uid } })
  return { raw, framer: create_framer(), serial: 0, uid }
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

const connect_hello = async (server, transport, uid) => {
  const client = make_client(transport, uid)
  client.raw.send(bytes_of(`\0AUTH EXTERNAL ${hex_of(String(uid))}\r\nBEGIN\r\n`))
  await server.tick()
  assert.equal(DECODER.decode(client.raw.take()), `OK ${GUID}\r\n`)
  const hello = await driver_call(server, client, 'Hello')
  assert.ok(hello.reply !== null, hello.error?.body?.[0])
  client.serial = 1
  return { client, unique: hello.reply.body[0] }
}

await test('a system-bus server enforces own, send, eavesdrop, monitor and admin policy checks', async () => {
  const { policy } = await make_policy(
    {
      '10.json': doc([
        { effect: 'allow', user: 'alice', own: 'org.alice.Allowed' },
        { effect: 'allow', user: 'alice', sendDestination: 'org.example.Allowed' },
        { effect: 'allow', user: 'alice', eavesdrop: true },
      ]),
    },
    { users: { 1000: 'alice' } },
  )
  const transport = create_loopback_transport()
  const server = create_server({ transport, guid: GUID, policy })
  const alice = await connect_hello(server, transport, 1000)
  const dave = await connect_hello(server, transport, 1001)
  const root = await connect_hello(server, transport, 0)

  const denied_own = await driver_call(server, alice.client, 'RequestName', 'su', ['org.example.Foo', 0])
  assert.equal(denied_own.error.fields.errorName, 'org.freedesktop.DBus.Error.AccessDenied')
  const allowed_own = await driver_call(server, alice.client, 'RequestName', 'su', ['org.alice.Allowed', 0])
  assert.deepEqual(allowed_own.reply.body, [1])
  const root_own = await driver_call(server, root.client, 'RequestName', 'su', ['org.example.Root', 0])
  assert.deepEqual(root_own.reply.body, [1])

  const denied_call = await send_call(server, alice.client, {
    destination: 'org.example.Unknown',
    path: '/x',
    interface: 'org.example.Iface',
    member: 'Call',
  })
  assert.equal(denied_call.error.fields.errorName, 'org.freedesktop.DBus.Error.AccessDenied')
  const allowed_call = await send_call(server, alice.client, {
    destination: 'org.example.Allowed',
    path: '/x',
    interface: 'org.example.Iface',
    member: 'Call',
  })
  assert.equal(allowed_call.error.fields.errorName, 'org.freedesktop.DBus.Error.ServiceUnknown')
  const root_unknown = await send_call(server, root.client, {
    destination: 'org.example.Unknown',
    path: '/x',
    interface: 'org.example.Iface',
    member: 'Call',
  })
  assert.equal(root_unknown.error.fields.errorName, 'org.freedesktop.DBus.Error.AccessDenied')

  const eavesdrop = await driver_call(server, alice.client, 'AddMatch', 's', ["type='method_call',eavesdrop='true'"])
  assert.ok(eavesdrop.reply !== null, eavesdrop.error?.body?.[0])
  const root_eavesdrop = await driver_call(server, root.client, 'AddMatch', 's', [
    "type='method_call',eavesdrop='true'",
  ])
  assert.ok(root_eavesdrop.reply !== null)

  const env_denied = await driver_call(server, alice.client, 'UpdateActivationEnvironment', 'a{ss}', [
    new Map([['A', 'B']]),
  ])
  assert.equal(env_denied.error.fields.errorName, 'org.freedesktop.DBus.Error.AccessDenied')
  const env_allowed = await driver_call(server, root.client, 'UpdateActivationEnvironment', 'a{ss}', [
    new Map([['A', 'B']]),
  ])
  assert.ok(env_allowed.reply !== null)

  const reload_denied = await driver_call(server, alice.client, 'ReloadConfig')
  assert.equal(reload_denied.error.fields.errorName, 'org.freedesktop.DBus.Error.AccessDenied')
  root.client.raw.send(build_message({
    type: 'method_call',
    serial: next_serial(root.client),
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: DRIVER_INTERFACE,
    member: 'ReloadConfig',
  }))
  await server.tick()
  await Promise.resolve()
  await server.tick()
  assert.ok(take_messages(root.client).some((message) => message.type === 'method_return'))

  const monitor_denied = await send_call(server, dave.client, {
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: MONITORING_INTERFACE,
    member: 'BecomeMonitor',
    signature: 'asu',
    body: [[], 0],
  })
  assert.equal(monitor_denied.error.fields.errorName, 'org.freedesktop.DBus.Error.AccessDenied')
  const monitor_allowed = await send_call(server, root.client, {
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: MONITORING_INTERFACE,
    member: 'BecomeMonitor',
    signature: 'asu',
    body: [[], 0],
  })
  assert.ok(monitor_allowed.reply !== null, monitor_allowed.error?.body?.[0])
})
