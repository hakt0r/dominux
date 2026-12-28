import { test, assert } from 'test:runner'
import { build_message, parse_message } from '../src/dbus/message.js'
import { create_activator } from '../src/dbusd/activator.js'
import { create_framer } from '../src/dbusd/framing.js'
import { create_loopback_transport } from '../src/dbusd/loopback.js'
import { create_server } from '../src/dbusd/server.js'
import {
  create_service_registry,
  default_service_dirs,
  load_service_files,
  parse_service_file,
  tokenize_exec,
} from '../src/dbusd/services.js'
import {
  DRIVER_INTERFACE,
  DRIVER_NAME,
  DRIVER_PATH,
  ERROR_NAMES,
} from '../src/dbusd/errors.js'

const ENCODER = new TextEncoder()
const DECODER = new TextDecoder()
const GUID = '0123456789abcdef0123456789abcdef'
const UID = 1000
const UID_HEX = '31303030'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const bytes_of = (text) => ENCODER.encode(text)

const SERVICE = (name, exec, extra = '') =>
  `[D-BUS Service]\nName=${name}\nExec=${exec}\n${extra}`

const deferred = () => {
  const { promise, resolve, reject } = Promise.withResolvers()
  return { promise, resolve, reject }
}

await test('Exec tokenization handles quotes and escapes without a shell', () => {
  assert.deepEqual(tokenize_exec('/usr/bin/tool --flag "a b" \'c d\' e\\ f'), [
    '/usr/bin/tool', '--flag', 'a b', 'c d', 'e f',
  ])
  assert.deepEqual(tokenize_exec('tool "escaped \\"quote\\""'), ['tool', 'escaped "quote"'])
  assert.deepEqual(tokenize_exec('tool $(echo nope);rm'), ['tool', '$(echo', 'nope);rm'])
  assert.ok(tokenize_exec('') instanceof Error)
  assert.ok(tokenize_exec('   ') instanceof Error)
  assert.ok(tokenize_exec('tool "unterminated') instanceof Error)
  assert.ok(tokenize_exec('tool trailing\\') instanceof Error)
  assert.ok(tokenize_exec('tool\0bad') instanceof Error)
})

await test('service files parse the D-Bus section and reject malformed definitions', () => {
  const parsed = parse_service_file(
    SERVICE('org.example.Helper', '/usr/bin/helper --serve "arg one"', 'User=root\nSystemdService=helper.service\nAssumedAppArmorLabel=dominux\nX-Dominux-Service=helper\n'),
    '/a/helper.service',
  )
  assert.equal(parsed.ok, true, parsed.error?.message)
  assert.equal(parsed.service.name, 'org.example.Helper')
  assert.deepEqual(parsed.service.argv, ['/usr/bin/helper', '--serve', 'arg one'])
  assert.equal(parsed.service.user, 'root')
  assert.equal(parsed.service.systemdService, 'helper.service')
  assert.equal(parsed.service.assumedAppArmorLabel, 'dominux')
  assert.equal(parsed.service.dominuxService, 'helper')
  assert.equal(parsed.service.path, '/a/helper.service')

  const invalid = [
    'Name=org.example.NoSection\nExec=/bin/true\n',
    '[Other]\nName=org.example.WrongSection\nExec=/bin/true\n',
    '[D-BUS Service]\nExec=/bin/true\n',
    '[D-BUS Service]\nName=not valid\nExec=/bin/true\n',
    `[D-BUS Service]\nName=${DRIVER_NAME}\nExec=/bin/true\n`,
    '[D-BUS Service]\nName=org.example.NoExec\n',
    '[D-BUS Service]\nName=org.example.BadExec\nExec="/bin/true\n',
    '[D-BUS Service]\nName=org.example.NoEquals\n',
  ]
  for (const text of invalid) {
    const result = parse_service_file(text, '/a/bad.service')
    assert.equal(result.ok, false, text)
    assert.ok(result.error instanceof Error)
  }
})

await test('service discovery respects directory order, reports duplicates and skips invalid files', async () => {
  const files = {
    '/a/one.service': SERVICE('org.example.One', '/bin/one'),
    '/a/zdup.service': SERVICE('org.example.One', '/bin/duplicate'),
    '/b/two.service': SERVICE('org.example.Two', '/bin/two --flag'),
    '/b/bad.service': 'not a service file',
    '/b/ignored.txt': 'x',
  }
  const loaded = await load_service_files({
    scope: 'session',
    dirs: ['/a', '/b'],
    readDir: async (dir) => Object.keys(files).filter((path) => path.startsWith(`${dir}/`)).map((path) => path.split('/').pop()),
    readFile: async (path) => files[path],
  })
  assert.deepEqual([...loaded.services.keys()].sort(), ['org.example.One', 'org.example.Two'])
  assert.equal(loaded.services.get('org.example.One').argv[0], '/bin/one')
  assert.equal(loaded.errors.length, 2)
  assert.ok(loaded.errors.some((entry) => /duplicate service name/.test(entry.message)))
  assert.ok(loaded.errors.some((entry) => /bad\.service/.test(entry.message)))

  const messages = []
  let current = { '/a/one.service': SERVICE('org.example.One', '/bin/one') }
  const registry = create_service_registry({
    scope: 'session',
    dirs: ['/a'],
    log: (message) => messages.push(message),
    readDir: async () => Object.keys(current).map((path) => path.split('/').pop()),
    readFile: async (path) => current[path],
  })
  await registry.reload()
  assert.deepEqual(registry.names(), ['org.example.One'])
  current = { '/a/one.service': 'bad' }
  await registry.reload()
  assert.deepEqual(registry.names(), [])
  assert.ok(messages.some((line) => line.includes('service file ignored')))

  const session_dirs = default_service_dirs('session', {
    HOME: '/home/u',
    XDG_DATA_HOME: '/data/home',
    XDG_DATA_DIRS: '/usr/local/share:/usr/share',
  })
  assert.deepEqual(session_dirs, [
    '/data/home/dbus-1/services',
    '/usr/local/share/dbus-1/services',
    '/usr/share/dbus-1/services',
  ])
  assert.deepEqual(default_service_dirs('system', {}), [
    '/usr/share/dbus-1/system-services',
    '/usr/local/share/dbus-1/system-services',
  ])
})

const entry_for = (overrides = {}) => ({
  name: 'org.example.Auto',
  argv: ['/bin/auto', '--serve'],
  exec: '/bin/auto --serve',
  user: null,
  systemdService: null,
  assumedAppArmorLabel: null,
  dominuxService: null,
  path: '/services/auto.service',
  ...overrides,
})

const registry_of = (entries) => {
  const services = new Map(entries.map((entry) => [entry.name, entry]))
  return {
    names: () => [...services.keys()].sort(),
    get: (name) => services.get(name) ?? null,
    has: (name) => services.has(name),
    reload: async () => null,
  }
}

const fake_child = () => ({
  pid: 123,
  status: new Promise(() => {}),
  kill: () => {},
})

await test('exec activation spawns argv directly with the bus environment and deduplicates in-flight starts', async () => {
  const calls = []
  let release_wait = null
  const wait_gate = new Promise((resolve) => {
    release_wait = resolve
  })
  const activator = create_activator({
    scope: 'session',
    runtime: '/run/dominux/s1',
    socket_path: '/run/dominux/s1/bus',
    registry: registry_of([entry_for()]),
    activation_env: () => new Map([['EXTRA', 'value']]),
    spawn: async (spec) => {
      calls.push(spec)
      return fake_child()
    },
    wait_for_name: async () => {
      await wait_gate
      return true
    },
    has_owner: () => false,
    allow_exec: true,
  })
  const first = activator.start('org.example.Auto')
  const second = activator.start('org.example.Auto')
  await sleep(5)
  release_wait()
  const [one, two] = await Promise.all([first, second])
  assert.equal(one.ok, true)
  assert.equal(one.status, 'started')
  assert.equal(two.ok, true)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].argv, ['/bin/auto', '--serve'])
  assert.equal(calls[0].env.DBUS_SESSION_BUS_ADDRESS, 'unix:path=/run/dominux/s1/bus')
  assert.equal(calls[0].env.DOMINUX_RUNTIME_DIR, '/run/dominux/s1')
  assert.equal(calls[0].env.DOMINUX_SCOPE, 'session')
  assert.equal(calls[0].env.EXTRA, 'value')
  assert.equal(activator.in_flight, 0)
})

await test('exec activation reports running, unknown, exit, timeout, spawn failure and disabled exec', async () => {
  const running = create_activator({
    registry: registry_of([entry_for()]),
    has_owner: () => true,
    allow_exec: true,
  })
  const already = await running.start('org.example.Auto')
  assert.equal(already.ok, true)
  assert.equal(already.status, 'running')
  const unknown = await running.start('org.example.None')
  assert.ok(unknown instanceof Error)
  assert.equal(unknown.dbusName, ERROR_NAMES.ServiceUnknown)

  const exited = create_activator({
    registry: registry_of([entry_for()]),
    spawn: async () => ({ ...fake_child(), status: Promise.resolve({ code: 3, signal: null, success: false }) }),
    wait_for_name: () => new Promise(() => {}),
    has_owner: () => false,
    allow_exec: true,
  })
  const exit_result = await exited.start('org.example.Auto')
  assert.ok(exit_result instanceof Error)
  assert.equal(exit_result.dbusName, ERROR_NAMES.SpawnChildExited)

  const signaled = create_activator({
    registry: registry_of([entry_for()]),
    spawn: async () => ({ ...fake_child(), status: Promise.resolve({ code: null, signal: 'SIGKILL', success: false }) }),
    wait_for_name: () => new Promise(() => {}),
    has_owner: () => false,
    allow_exec: true,
  })
  const signal_result = await signaled.start('org.example.Auto')
  assert.equal(signal_result.dbusName, ERROR_NAMES.SpawnChildSignaled)

  let killed = 0
  const timed_out = create_activator({
    registry: registry_of([entry_for()]),
    spawn: async () => ({ ...fake_child(), kill: () => { killed += 1 } }),
    wait_for_name: async () => false,
    has_owner: () => false,
    allow_exec: true,
    timeout_ms: 20,
  })
  const timeout_result = await timed_out.start('org.example.Auto')
  assert.ok(timeout_result instanceof Error)
  assert.equal(timeout_result.dbusName, ERROR_NAMES.NoReply)
  assert.equal(killed, 1)

  const failed_spawn = create_activator({
    registry: registry_of([entry_for()]),
    spawn: async () => new Error('no such binary'),
    wait_for_name: async () => true,
    has_owner: () => false,
    allow_exec: true,
  })
  const spawn_result = await failed_spawn.start('org.example.Auto')
  assert.equal(spawn_result.dbusName, ERROR_NAMES.SpawnExecFailed)

  const system = create_activator({
    scope: 'system',
    registry: registry_of([entry_for()]),
    spawn: async () => fake_child(),
    wait_for_name: async () => true,
    has_owner: () => false,
    allow_exec: false,
  })
  const disabled = await system.start('org.example.Auto')
  assert.equal(disabled.dbusName, ERROR_NAMES.SpawnPermissionsInvalid)
})

await test('supervisor activation uses the control socket, catalog mapping and fallback rules', async () => {
  const starts = []
  let closed = 0
  const make_control = (result) => async (path) => {
    assert.equal(path, '/run/dominux/s1/service.sock')
    return {
      start: async (unit, options) => {
        starts.push([unit, options.timeout_ms])
        return typeof result === 'function' ? result() : result
      },
      close: async () => {
        closed += 1
      },
    }
  }
  const entry = entry_for({ dominuxService: 'helper' })
  const supervisor = create_activator({
    scope: 'session',
    runtime: '/run/dominux/s1',
    socket_path: '/run/dominux/s1/bus',
    registry: registry_of([entry]),
    backend: 'supervisor',
    connect_control: make_control({ name: 'helper', active: 'active' }),
    wait_for_name: async () => true,
    has_owner: () => false,
    timeout_ms: 1000,
  })
  const started = await supervisor.start('org.example.Auto')
  assert.equal(started.ok, true)
  assert.equal(started.status, 'started')
  assert.deepEqual(starts, [['helper', 1000]])
  assert.equal(closed, 1)

  const catalog_entry = entry_for({ name: 'org.freedesktop.Notifications' })
  starts.length = 0
  const catalog_activator = create_activator({
    scope: 'session',
    runtime: '/run/dominux/s1',
    socket_path: '/run/dominux/s1/bus',
    registry: registry_of([catalog_entry]),
    backend: 'supervisor',
    connect_control: make_control({ active: 'active' }),
    wait_for_name: async () => true,
    has_owner: () => false,
  })
  const catalog_started = await catalog_activator.start('org.freedesktop.Notifications')
  assert.equal(catalog_started.ok, true)
  assert.equal(starts[0][0], 'notify')

  let spawned = 0
  const fallback = create_activator({
    scope: 'session',
    runtime: '/run/dominux/s1',
    socket_path: '/run/dominux/s1/bus',
    registry: registry_of([entry]),
    backend: 'auto',
    connect_control: async () => Object.assign(new Error('no socket'), { code: 'not-running' }),
    spawn: async () => {
      spawned += 1
      return fake_child()
    },
    wait_for_name: async () => true,
    has_owner: () => false,
    allow_exec: true,
  })
  const fallback_result = await fallback.start('org.example.Auto')
  assert.equal(fallback_result.ok, true)
  assert.equal(spawned, 1)

  const failed = create_activator({
    scope: 'session',
    runtime: '/run/dominux/s1',
    socket_path: '/run/dominux/s1/bus',
    registry: registry_of([entry]),
    backend: 'supervisor',
    connect_control: async () => ({
      start: async () => Object.assign(new Error('start failed'), { code: 'failed' }),
      close: async () => {},
    }),
    wait_for_name: async () => true,
    has_owner: () => false,
  })
  const failed_result = await failed.start('org.example.Auto')
  assert.equal(failed_result.dbusName, ERROR_NAMES.SpawnFailed)
})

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

const fake_activator = (name, start_impl) => {
  const names = new Set([name])
  const starts = []
  return {
    starts,
    api: {
      names: () => [...names].sort(),
      has: (target) => names.has(target),
      get: (target) => (names.has(target) ? entry_for({ name: target }) : null),
      start: (target) => {
        starts.push(target)
        return start_impl(target)
      },
      reload: async () => null,
    },
  }
}

await test('auto-start queues calls until the service acquires its name, with NO_AUTO_START and ListActivatableNames', async () => {
  const start = deferred()
  const fake = fake_activator('org.example.Auto', () => start.promise)
  const transport = create_loopback_transport()
  const server = create_server({ transport, guid: GUID, activator: fake.api, activation_timeout_ms: 500 })
  try {
    const a = await connect_hello(server, transport)
    const activatable = await driver_call(server, a.client, 'ListActivatableNames')
    assert.deepEqual(activatable.reply.body, [['org.example.Auto']])
    const no_start = await send_call(server, a.client, {
      destination: 'org.example.Auto',
      path: '/x',
      interface: 'org.example.Iface',
      member: 'NoStart',
      flags: 2,
    })
    assert.equal(no_start.error.fields.errorName, 'org.freedesktop.DBus.Error.ServiceUnknown')
    assert.deepEqual(fake.starts, [])
    const call = await send_call(server, a.client, {
      destination: 'org.example.Auto',
      path: '/x',
      interface: 'org.example.Iface',
      member: 'Ping',
      signature: 's',
      body: ['queued'],
    })
    assert.equal(call.reply, null)
    assert.deepEqual(fake.starts, ['org.example.Auto'])
    const b = await connect_hello(server, transport)
    const request = await driver_call(server, b.client, 'RequestName', 'su', ['org.example.Auto', 0])
    assert.deepEqual(request.reply.body, [1])
    const queued = request.messages.find((message) => message.type === 'method_call' && message.fields.member === 'Ping')
    assert.ok(queued !== undefined)
    assert.equal(queued.fields.sender, a.unique)
    assert.deepEqual(queued.body, ['queued'])
    const order = request.messages.map((message) => message.type === 'signal' ? `signal:${message.fields.member}` : `${message.type}:${message.fields.member ?? ''}`)
    assert.equal(order[0], 'signal:NameAcquired')
    assert.equal(order[1], 'method_return:')
    assert.equal(order[2], 'method_call:Ping')
    start.resolve({ ok: true, status: 'started' })
    await Promise.resolve()
    await server.tick()
  } finally {
    start.resolve({ ok: true, status: 'started' })
    await server.close()
  }
})

await test('UpdateActivationEnvironment reaches a subsequent exec activation', async () => {
  let spawned = null
  const transport = create_loopback_transport()
  const server = create_server({
    transport,
    guid: GUID,
    service_registry: registry_of([entry_for({ name: 'org.example.Env' })]),
    activation: {
      backend: 'exec',
      runtime: '/run/dominux',
      socket_path: '/run/dominux/bus',
      allow_exec: true,
      spawn: async (spec) => {
        spawned = spec
        return fake_child()
      },
    },
    activation_timeout_ms: 50,
  })
  try {
    const a = await connect_hello(server, transport)
    const env_reply = await driver_call(server, a.client, 'UpdateActivationEnvironment', 'a{ss}', [new Map([['FOO', 'bar']])])
    assert.ok(env_reply.reply !== null)
    const call = await send_call(server, a.client, {
      destination: 'org.example.Env',
      path: '/x',
      interface: 'org.example.Iface',
      member: 'Ping',
    })
    assert.equal(call.reply, null)
    await sleep(5)
    await server.tick()
    assert.ok(spawned !== null)
    assert.equal(spawned.env.FOO, 'bar')
    assert.equal(spawned.env.DBUS_SESSION_BUS_ADDRESS, 'unix:path=/run/dominux/bus')
  } finally {
    await server.close()
  }
})

await test('StartServiceByName replies after activation, activation failures propagate, and pending calls are bounded', async () => {
  const pending_start = deferred()
  const fake = fake_activator('org.example.Auto', () => pending_start.promise)
  const transport = create_loopback_transport()
  const server = create_server({
    transport,
    guid: GUID,
    activator: fake.api,
    activation_timeout_ms: 100,
    max_pending_calls: 1,
  })
  try {
    const a = await connect_hello(server, transport)
    const start_serial = next_serial(a.client)
    a.client.raw.send(build_message({
      type: 'method_call',
      serial: start_serial,
      destination: DRIVER_NAME,
      path: DRIVER_PATH,
      interface: DRIVER_INTERFACE,
      member: 'StartServiceByName',
      signature: 'su',
      body: ['org.example.Auto', 0],
    }))
    await server.tick()
    assert.equal(take_messages(a.client).length, 0)
    pending_start.resolve({ ok: true, status: 'started' })
    await Promise.resolve()
    await Promise.resolve()
    await server.tick()
    const started = take_messages(a.client).find((message) => message.fields.replySerial === start_serial)
    assert.ok(started !== undefined)
    assert.deepEqual(started.body, [1])

    const already = await driver_call(server, a.client, 'StartServiceByName', 'su', ['org.example.QueueOwned', 0])
    assert.equal(already.error.fields.errorName, 'org.freedesktop.DBus.Error.ServiceUnknown')

    const fail_deferred = deferred()
    const failing = fake_activator('org.example.Fail', () => fail_deferred.promise)
    const fail_transport = create_loopback_transport()
    const fail_server = create_server({ transport: fail_transport, guid: GUID, activator: failing.api })
    try {
      const fa = await connect_hello(fail_server, fail_transport)
      const fail_serial = next_serial(fa.client)
      fa.client.raw.send(build_message({
        type: 'method_call',
        serial: fail_serial,
        destination: DRIVER_NAME,
        path: DRIVER_PATH,
        interface: DRIVER_INTERFACE,
        member: 'StartServiceByName',
        signature: 'su',
        body: ['org.example.Fail', 0],
      }))
      await fail_server.tick()
      assert.equal(take_messages(fa.client).length, 0)
      fail_deferred.resolve(Object.assign(new Error('boom'), { dbusName: ERROR_NAMES.SpawnExecFailed }))
      await Promise.resolve()
      await Promise.resolve()
      await fail_server.tick()
      const failure = take_messages(fa.client).find((message) => message.fields.replySerial === fail_serial)
      assert.equal(failure.fields.errorName, ERROR_NAMES.SpawnExecFailed)
    } finally {
      fail_deferred.resolve(Object.assign(new Error('done'), { dbusName: ERROR_NAMES.Failed }))
      await fail_server.close()
    }

    const queue_deferred = deferred()
    const queued_fail = fake_activator('org.example.Fail', () => queue_deferred.promise)
    const queued_transport = create_loopback_transport()
    const queued_server = create_server({
      transport: queued_transport,
      guid: GUID,
      activator: queued_fail.api,
      max_pending_calls: 1,
    })
    try {
      const qa = await connect_hello(queued_server, queued_transport)
      const call1 = await send_call(queued_server, qa.client, {
        destination: 'org.example.Fail',
        path: '/x',
        interface: 'org.example.Iface',
        member: 'One',
      })
      const call2 = await send_call(queued_server, qa.client, {
        destination: 'org.example.Fail',
        path: '/x',
        interface: 'org.example.Iface',
        member: 'Two',
      })
      assert.equal(call1.reply, null)
      assert.equal(call2.error.fields.errorName, 'org.freedesktop.DBus.Error.LimitsExceeded')
      queue_deferred.resolve(Object.assign(new Error('boom'), { dbusName: ERROR_NAMES.SpawnExecFailed }))
      await Promise.resolve()
      await Promise.resolve()
      await queued_server.tick()
      const failed_calls = take_messages(qa.client)
      assert.ok(failed_calls.some((message) => message.fields.errorName === ERROR_NAMES.SpawnExecFailed))
    } finally {
      queue_deferred.resolve(Object.assign(new Error('done'), { dbusName: ERROR_NAMES.Failed }))
      await queued_server.close()
    }

    const timeout_fake = fake_activator('org.example.Slow', () => new Promise(() => {}))
    const timeout_transport = create_loopback_transport()
    const timeout_server = create_server({
      transport: timeout_transport,
      guid: GUID,
      activator: timeout_fake.api,
      activation_timeout_ms: 15,
    })
    try {
      const ta = await connect_hello(timeout_server, timeout_transport)
      const slow = await send_call(timeout_server, ta.client, {
        destination: 'org.example.Slow',
        path: '/x',
        interface: 'org.example.Iface',
        member: 'Wait',
      })
      assert.equal(slow.reply, null)
      await sleep(30)
      await timeout_server.tick()
      const timed_out = take_messages(ta.client)
      assert.ok(timed_out.some((message) => message.fields.errorName === ERROR_NAMES.NoReply))
    } finally {
      await timeout_server.close()
    }
  } finally {
    pending_start.resolve({ ok: true, status: 'started' })
    await server.close()
  }
})
