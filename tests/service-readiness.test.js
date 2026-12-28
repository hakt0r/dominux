import { assert, test } from 'test:runner'
import { create_dbus_probe } from '../src/service/dbus-probe.js'
import { probe_ready, ready_name } from '../src/service/readiness.js'
import { normalize } from '../src/service/definition.js'

const entry_of = (raw) => {
  const normalized = normalize({ scope: 'session', exec: { binary: 'true' }, ...raw })
  assert.equal(normalized.ok, true, `${raw.name}: ${JSON.stringify(normalized.errors)}`)
  return { definition: normalized.definition }
}

await test('dbus-name probe queries NameHasOwner and caches one connection per bus', async () => {
  const requests = []
  const connects = []
  let closed = 0
  const connect = async (options) => {
    connects.push(options)
    return {
      connected: true,
      async call(request) {
        requests.push(request)
        return [['org.example.Owned', 'org.example.System'].includes(request.body[0])]
      },
      async close() {
        closed += 1
      },
    }
  }
  const probe = create_dbus_probe({
    connect,
    env: {},
    session_address: 'unix:path=/run/session/bus',
    system_address: 'unix:path=/run/system/bus',
    timeout: 250,
  })
  assert.equal(await probe.dbus_name('org.example.Owned', 'session'), true)
  assert.equal(await probe.dbus_name('org.example.Missing', undefined), false)
  assert.equal(connects.length, 1)
  assert.equal(connects[0].address, 'unix:path=/run/session/bus')
  assert.equal(connects[0].timeout, 250)
  assert.equal(connects[0].auth_timeout, 250)
  assert.equal(requests.length, 2)
  assert.deepEqual(requests[0], {
    destination: 'org.freedesktop.DBus',
    path: '/org/freedesktop/DBus',
    interface: 'org.freedesktop.DBus',
    member: 'NameHasOwner',
    signature: 's',
    body: ['org.example.Owned'],
    timeout: 250,
  })
  assert.equal(await probe.dbus_name('org.example.System', 'system'), true)
  assert.equal(connects.length, 2)
  assert.equal(connects[1].address, 'unix:path=/run/system/bus')
  assert.equal(requests[2].body[0], 'org.example.System')
  await probe.close()
  assert.equal(closed, 2)
  assert.equal(await probe.dbus_name('org.example.Owned', 'session'), false)
  assert.equal(connects.length, 2)
})

await test('dbus-name probe falls back across addresses and returns false when no bus is available', async () => {
  const attempted = []
  const probe = create_dbus_probe({
    connect: async ({ address }) => {
      attempted.push(address)
      return new Error('dbus: connect failed')
    },
    env: { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/env/bus' },
    runtime: '/run/runtime',
    session_address: 'unix:path=/run/preferred/bus',
  })
  assert.equal(await probe.dbus_name('org.example.A', 'session'), false)
  assert.deepEqual(attempted, [
    'unix:path=/run/preferred/bus',
    'unix:path=/run/env/bus',
    'unix:path=/run/runtime/bus',
  ])
  assert.equal(await probe.dbus_name('org.example.A', 'system'), false)
  assert.ok(attempted.includes('unix:path=/run/dbus/system_bus_socket'))
  const rejected = create_dbus_probe({
    connect: async () => {
      throw new Error('boom')
    },
    env: {},
    session_address: 'unix:path=/run/none',
  })
  assert.equal(await rejected.dbus_name('org.example.A', 'session'), false)
  assert.equal(await rejected.dbus_name('', 'session'), false)
})

await test('dbus-name probe treats timeout, error and non-boolean values as false and reconnects', async () => {
  const replies = [new Error('org.freedesktop.DBus.Error.NoReply: timeout'), [true], ['true'], [false], null]
  const close_ids = []
  let connects = 0
  let reply_index = 0
  const connect = async () => {
    const id = connects
    connects += 1
    return {
      connected: true,
      async call() {
        const value = replies[reply_index]
        reply_index += 1
        return value
      },
      async close() {
        close_ids.push(id)
      },
    }
  }
  const probe = create_dbus_probe({ connect, env: {}, session_address: 'unix:path=/run/bus' })
  assert.equal(await probe.dbus_name('org.example.A', 'session'), false)
  assert.equal(await probe.dbus_name('org.example.A', 'session'), true)
  assert.equal(await probe.dbus_name('org.example.A', 'session'), false)
  assert.equal(await probe.dbus_name('org.example.A', 'session'), false)
  assert.equal(await probe.dbus_name('org.example.A', 'session'), false)
  assert.equal(connects, 2)
  assert.deepEqual(close_ids, [0])
  await probe.close()
  assert.deepEqual(close_ids, [0, 1])
  const throwing = create_dbus_probe({
    connect: async () => ({
      connected: true,
      async call() {
        throw new Error('no reply')
      },
      async close() {},
    }),
    env: {},
    session_address: 'unix:path=/run/throwing',
  })
  assert.equal(await throwing.dbus_name('org.example.T', 'session'), false)
})

await test('readiness probe passes readyName and readyBus to the dbus probe', async () => {
  const seen = []
  const notify = entry_of({
    name: 'notify',
    ready: 'dbus-name',
    readyName: 'org.freedesktop.Notifications',
    readyBus: 'system',
  })
  const probe = {
    dbus_name: async (name, bus) => {
      seen.push([name, bus])
      return true
    },
  }
  assert.equal(await probe_ready(notify, { probe, roots: {} }), true)
  assert.deepEqual(seen, [['org.freedesktop.Notifications', 'system']])
  const inline = entry_of({ name: 'inline', ready: 'dbus-name:org.example.Inline' })
  assert.equal(ready_name(inline.definition), 'org.example.Inline')
  assert.equal(await probe_ready(inline, { probe, roots: {} }), true)
  assert.deepEqual(seen[1], ['org.example.Inline', 'session'])
  const failing = {
    dbus_name: async () => {
      throw new Error('org.freedesktop.DBus.Error.NoReply')
    },
  }
  assert.equal(await probe_ready(inline, { probe: failing, roots: {} }), false)
})
