import { assert, test } from 'test:runner'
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
import { DRIVER_INTERFACE, DRIVER_NAME, DRIVER_PATH, ERROR_NAMES } from '../src/dbusd/errors.js'
import {
  bytes_of,
  connect_hello,
  DECODER,
  deferred,
  driver_call,
  ENCODER,
  entry_for,
  fake_activator,
  fake_child,
  GUID,
  make_client,
  next_serial,
  registry_of,
  send_call,
  SERVICE,
  sleep,
  take_messages,
  UID,
  UID_HEX,
} from './dbusd-services-helpers.js'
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
    const env_reply = await driver_call(server, a.client, 'UpdateActivationEnvironment', 'a{ss}', [
      new Map([['FOO', 'bar']]),
    ])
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
