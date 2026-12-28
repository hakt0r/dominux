import { assert, test } from 'test:runner'
import { mkdir, remove, writeFile } from 'rt:io'
import { normalize } from '../src/service/definition.js'
import { build_plan } from '../src/service/plan.js'
import { create_supervisor } from '../src/service/supervisor.js'
import { probe_definition_health, probe_health } from '../src/service/health.js'
import { fake_child } from './fixtures/service/helpers.js'

const ROOTS = Object.freeze({
  scope: 'session',
  session_id: 'health',
  runtime: '/run/dominux-health',
  state: '/state/dominux-health',
  log: '/log/dominux-health',
})

await test('socket health probes a relative path and only connects when opt-in and eager', async () => {
  const seen = []
  const checks = {
    socket: async (path) => {
      seen.push(['socket', path])
      return path === '/run/x/bus'
    },
    connect_socket: async (path) => {
      seen.push(['connect', path])
      return true
    },
  }
  assert.equal(await probe_health({ kind: 'socket', path: 'bus' }, { roots: { runtime: '/run/x' }, checks }), true)
  assert.equal(await probe_health({ kind: 'socket', path: 'missing' }, { roots: { runtime: '/run/x' }, checks }), false)
  const eager = {
    name: 'bus',
    scope: 'session',
    exec: { binary: 'true' },
    sockets: [{ name: 'bus', path: 'bus', activation: 'eager' }],
  }
  assert.equal(
    await probe_definition_health({ health: { kind: 'socket', path: 'bus' }, sockets: eager.sockets }, {
      roots: { runtime: '/run/x' },
      checks,
      connect: true,
    }),
    true,
  )
  const on_demand = { ...eager, sockets: [{ name: 'bus', path: 'bus', activation: 'on-demand' }] }
  assert.equal(
    await probe_definition_health({ health: { kind: 'socket', path: 'bus' }, sockets: on_demand.sockets }, {
      roots: { runtime: '/run/x' },
      checks,
      connect: true,
    }),
    true,
  )
  assert.deepEqual(seen.filter(([kind]) => kind === 'connect'), [['connect', '/run/x/bus']])
})

await test('path and dbus-name probes accept injected checks and default to unknown when uncheckable', async () => {
  const paths = []
  assert.equal(
    await probe_health({ kind: 'path', path: 'flag' }, {
      roots: { runtime: '/run/x' },
      checks: {
        path: async (path) => {
          paths.push(path)
          return true
        },
      },
    }),
    true,
  )
  assert.deepEqual(paths, ['/run/x/flag'])
  assert.equal(
    await probe_health({ kind: 'path', path: '/etc/present' }, { checks: { exists: async () => false } }),
    false,
  )
  const queries = []
  assert.equal(
    await probe_health({ kind: 'dbus-name', name: 'org.bluez', bus: 'system' }, {
      checks: {
        dbus_name: async (name, bus) => {
          queries.push([name, bus])
          return true
        },
      },
    }),
    true,
  )
  assert.deepEqual(queries, [['org.bluez', 'system']])
  assert.equal(
    await probe_health({ kind: 'dbus-name', name: 'org.bluez' }, { checks: { dbus_name: async () => false } }),
    false,
  )
  assert.equal(await probe_health({ kind: 'dbus-name', name: 'org.bluez' }, {}), null)
  assert.equal(await probe_health({ kind: 'dbus-name', name: '' }, {}), null)
  const root = `/tmp/dominux-health-${Date.now()}`
  try {
    await mkdir(root)
    await writeFile(`${root}/present`, 'ok')
    assert.equal(await probe_health({ kind: 'path', path: `${root}/present` }, {}), true)
    assert.equal(await probe_health({ kind: 'path', path: `${root}/absent` }, {}), false)
    assert.equal(await probe_health({ kind: 'socket', path: `${root}/present` }, {}), true)
  } finally {
    await remove(root, { recursive: true })
  }
})

await test('watchdog and unknown health kinds report state or null', async () => {
  assert.equal(await probe_health({ kind: 'watchdog' }, { record: { active: 'active', lastError: null } }), true)
  assert.equal(
    await probe_health({ kind: 'watchdog' }, { record: { active: 'failed', lastError: 'watchdog-timeout' } }),
    false,
  )
  assert.equal(await probe_health({ kind: 'watchdog' }, {}), null)
  assert.equal(await probe_health({ kind: 'watchdog' }, { checks: { watchdog: async () => false } }), false)
  assert.equal(await probe_health({ kind: 'mystery' }, {}), null)
  assert.equal(await probe_health(null, {}), null)
  const normalized = normalize({ name: 'hi', scope: 'session', exec: { binary: 'true' }, health: { kind: 'watchdog' } })
  assert.equal(normalized.ok, true, JSON.stringify(normalized.errors))
  assert.equal(normalized.definition.health.kind, 'watchdog')
})

await test('the supervisor records health from the probe and clears it on stop', async () => {
  const definition = normalize({
    name: 'box',
    scope: 'session',
    exec: { binary: 'true' },
    ready: 'immediate',
    health: { kind: 'socket', path: 'box.sock' },
  }).definition
  const plan = build_plan([definition], { known: [definition] })
  assert.equal(plan.ok, true)
  const supervisor = create_supervisor(plan, {
    roots: ROOTS,
    session_id: 'health',
    spawn: async () => fake_child(300),
    ensure_dir: async () => {},
    rotate_log: false,
    write_state: async () => {},
    sweep: false,
    bind_sockets: false,
    bind_notify: false,
    control: false,
    health_checks: { socket: async (path) => path === '/run/dominux-health/box.sock' },
  })
  await supervisor.start()
  assert.equal(supervisor.records().box.healthy, true)
  await supervisor.stop()
  assert.equal(supervisor.records().box.healthy, null)

  const unhealthy = create_supervisor(plan, {
    roots: ROOTS,
    session_id: 'health',
    spawn: async () => fake_child(301),
    ensure_dir: async () => {},
    rotate_log: false,
    write_state: async () => {},
    sweep: false,
    bind_sockets: false,
    bind_notify: false,
    control: false,
    health_checks: { socket: async () => false },
  })
  await unhealthy.start()
  assert.equal(unhealthy.records().box.healthy, false)
  await unhealthy.stop()
})
