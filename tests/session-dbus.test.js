import { assert, test } from 'test:runner'
import { BY_NAME } from '../tools/service/catalog/index.js'
import { normalize } from '../src/service/definition.js'
import { build_plan } from '../src/service/plan.js'
import { create_supervisor } from '../src/service/supervisor.js'
import { BUILTIN, normalize_profile } from '../tools/session/profile.js'
import { component_env, COMPONENTS, MODES, resolve } from '../tools/session/components.js'
import { build_session_services, load_session_overrides } from '../tools/session/services.js'
import { flag_service_choices, preference } from '../tools/session/config.js'
import { session_env } from '../tools/session/plan.js'
import { service_environment } from '../src/service/settings.js'
import { session_runtime, session_runtime_root } from '../tools/session/runtime.js'
import { fake_child, flush_microtasks } from './fixtures/service/helpers.js'

const ROOTS = Object.freeze({
  scope: 'session',
  session_id: 'test',
  runtime: '/run/dominus-test',
  state: '/state/dominus-test',
  log: '/log/dominus-test',
})
const CONTEXT = Object.freeze({
  profile: 'dominux',
  managed_by: 'session',
  systemd_probe: false,
  uid: 1000,
  binaries: new Set(),
  paths: new Set(),
  bundle: {},
  sockets: new Set(),
  env: {},
  nested: false,
})

const prepared_of = (overrides = {}, extra = {}) => ({
  profile: BUILTIN.dominux,
  context: { ...CONTEXT, ...(extra.context ?? {}) },
  runtime: extra.runtime ?? ROOTS.runtime,
  wayland: { active: false },
  wm_command: 'i3 -c /x',
  resident: 'rofi',
  bar_command: ['/bin/bar'],
  apps: [],
  server_argv: ['/bin/server'],
  external_server: false,
  overrides,
})

const dbus_row = (rows) => rows.find((row) => row.name === 'dbus')

await test('catalog exposes dbus-system as an opt-in system bus with socket name bus', () => {
  const system = BY_NAME['dbus-system']
  assert.equal(system.enabledBy.length, 0)
  assert.equal(system.scope, 'system')
  assert.equal(system.sockets[0].name, 'bus')
  assert.equal(system.sockets[0].path, '/run/dbus/system_bus_socket')
  assert.equal(system.sockets[0].mode, 0o666)
  assert.equal(system.health.kind, 'dbus-name')
  assert.equal(system.health.name, 'org.freedesktop.DBus')
  assert.equal(system.health.bus, 'system')
  assert.equal(BY_NAME.dbus.sockets[0].name, 'bus')
  assert.equal(BY_NAME.dbus.ready, 'notify')
  const normalized = normalize(system)
  assert.equal(normalized.ok, true, JSON.stringify(normalized.errors))
  assert.equal(normalize(BY_NAME.dbus).definition.fatal, false)
})

await test('the default full session selects builtin dbus and exports its address', async () => {
  const res = await build_session_services(prepared_of())
  assert.equal(res.ok, true, JSON.stringify(res.errors))
  const dbus = dbus_row(res.rows)
  assert.equal(dbus.mode, 'builtin')
  assert.equal(dbus.manager, 'session')
  assert.equal(dbus.definition.ready, 'notify')
  assert.equal(dbus.definition.fatal, false)
  assert.deepEqual(dbus.definition.sockets.map((socket) => socket.name), ['bus'])
  const env = session_env(res.rows, ROOTS.runtime, BUILTIN.dominux)
  assert.equal(env.DBUS_SESSION_BUS_ADDRESS, `unix:path=${ROOTS.runtime}/bus`)
})

await test('builtin dbus stays in the private session runtime while host dbus is untouched', async () => {
  const runtime = session_runtime(session_runtime_root('/run/user/1000'), 'dominux', 1, 'seat0')
  const res = await build_session_services(prepared_of({}, { runtime }))
  assert.equal(res.ok, true, JSON.stringify(res.errors))
  const env = session_env(res.rows, runtime, BUILTIN.dominux)
  assert.equal(env.DBUS_SESSION_BUS_ADDRESS, `unix:path=${runtime}/bus`)
  assert.equal(runtime, '/run/user/1000/dominux/sessions/dominux-seat0-1')
  const nested_context = { ...CONTEXT, nested: true, env: { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' } }
  const nested = await build_session_services(prepared_of({}, { runtime, context: nested_context }))
  assert.equal(nested.ok, true, JSON.stringify(nested.errors))
  assert.equal(dbus_row(nested.rows).mode, 'inherit')
  assert.equal(session_env(nested.rows, runtime, BUILTIN.dominux).DBUS_SESSION_BUS_ADDRESS, undefined)
})

await test('a session-managed secret service gets its own keyring control directory', async () => {
  const runtime = session_runtime(session_runtime_root('/run/user/1000'), 'dominux', 1, 'seat0')
  const res = await build_session_services(prepared_of({ secrets: 'system' }, {
    runtime,
    context: { binaries: new Set(['gnome-keyring-daemon']) },
  }))
  assert.equal(res.ok, true, JSON.stringify(res.errors))
  const secrets = res.rows.find((row) => row.name === 'secrets')
  assert.equal(secrets.mode, 'system')
  assert.equal(secrets.manager, 'session')
  assert.equal(secrets.definition.exec.binary, 'gnome-keyring-daemon')
  const env = session_env(res.rows, runtime, BUILTIN.dominux)
  assert.equal(env.GNOME_KEYRING_CONTROL, `${runtime}/keyring`)
  const unit_env = service_environment(secrets.definition, ROOTS, { session_id: 'test', base_env: env })
  assert.equal(unit_env.GNOME_KEYRING_CONTROL, `${runtime}/keyring`)
  const off = await build_session_services(prepared_of({ secrets: 'off' }, { runtime }))
  assert.equal(off.ok, true, JSON.stringify(off.errors))
  assert.equal(off.rows.find((row) => row.name === 'secrets'), undefined)
  assert.equal(session_env(off.rows, runtime, BUILTIN.dominux).GNOME_KEYRING_CONTROL, undefined)
  const missing = await build_session_services(prepared_of({}, { runtime }))
  assert.equal(missing.ok, true, JSON.stringify(missing.errors))
  assert.equal(session_env(missing.rows, runtime, BUILTIN.dominux).GNOME_KEYRING_CONTROL, undefined)
  const nested_context = {
    ...CONTEXT,
    nested: true,
    inheritedBus: true,
    env: { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/host/bus' },
  }
  const inherited = await build_session_services(prepared_of({}, {
    runtime,
    context: { ...nested_context, binaries: new Set(['gnome-keyring-daemon']) },
  }))
  assert.equal(inherited.ok, true, JSON.stringify(inherited.errors))
  assert.equal(session_env(inherited.rows, runtime, BUILTIN.dominux).GNOME_KEYRING_CONTROL, undefined)
})

await test('the default full session selects the builtin portal and nested sessions inherit', async () => {
  const res = await build_session_services(prepared_of())
  assert.equal(res.ok, true, JSON.stringify(res.errors))
  const portal = res.rows.find((row) => row.name === 'portal')
  assert.equal(portal.mode, 'builtin')
  assert.equal(portal.definition.exec.builtin, 'portal')
  const off_profile = normalize_profile({ ...BUILTIN.dominux, services: { portal: 'off' } }, 'dominux')
  const overrides = await load_session_overrides('/tmp/dominus-no-config', off_profile)
  const off = await build_session_services({ ...prepared_of(overrides), profile: off_profile })
  assert.equal(off.ok, true, JSON.stringify(off.errors))
  assert.equal(off.rows.find((row) => row.name === 'portal'), undefined)
  const nested_context = { ...CONTEXT, nested: true, env: { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/host/bus' } }
  const nested = await build_session_services(prepared_of({}, { context: nested_context }))
  assert.equal(nested.ok, true, JSON.stringify(nested.errors))
  assert.equal(nested.rows.find((row) => row.name === 'portal').mode, 'inherit')
})

await test('--dbus=builtin selects builtin and --dbus=external resolves system then bundle', async () => {
  assert.deepEqual(flag_service_choices({ dbus: 'builtin' }), { dbus: 'builtin' })
  assert.deepEqual(flag_service_choices({ dbus: 'external' }), { dbus: 'system' })
  assert.ok(flag_service_choices({ dbus: 'moon' }) instanceof Error)
  assert.equal(preference({ builtin: true }), 'builtin')
  assert.equal(preference({ system: true }), 'system')
  assert.equal(preference({ bundle: true }), 'bundle')
  assert.equal(preference({ inherit: true }), 'inherit')

  const builtin = await build_session_services(prepared_of({ dbus: 'builtin' }, {
    context: { binaries: new Set(['dbus-daemon']) },
  }))
  assert.equal(builtin.ok, true)
  assert.equal(dbus_row(builtin.rows).mode, 'builtin')

  const external = await build_session_services(prepared_of({ dbus: 'system' }, {
    context: { binaries: new Set(['dbus-daemon']) },
  }))
  assert.equal(external.ok, true)
  const dbus = dbus_row(external.rows)
  assert.equal(dbus.mode, 'system')
  assert.equal(dbus.binary, 'dbus-daemon')

  const missing = await build_session_services(prepared_of({ dbus: 'system' }))
  assert.equal(missing.ok, true)
  assert.equal(dbus_row(missing.rows), undefined)
  assert.equal(session_env(missing.rows, ROOTS.runtime, BUILTIN.dominux).DBUS_SESSION_BUS_ADDRESS, undefined)
})

await test('profile off disables the bus and nested hosts inherit without a unit', async () => {
  const off_profile = normalize_profile({ ...BUILTIN.dominux, services: { dbus: 'off' } }, 'dominux')
  const overrides = await load_session_overrides('/tmp/dominus-no-config', off_profile)
  assert.equal(overrides.dbus, 'off')
  const off = await build_session_services({ ...prepared_of(overrides), profile: off_profile })
  assert.equal(off.ok, true)
  assert.equal(dbus_row(off.rows), undefined)
  assert.equal(session_env(off.rows, ROOTS.runtime, off_profile).DBUS_SESSION_BUS_ADDRESS, undefined)

  const external_profile = normalize_profile({ ...BUILTIN.dominux, services: { dbus: 'external' } }, 'dominux')
  const mapped = await load_session_overrides('/tmp/dominus-no-config', external_profile)
  assert.equal(mapped.dbus, 'system')

  const nested_env = { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/host/bus' }
  const nested_context = { ...CONTEXT, nested: true, env: nested_env, sockets: new Set(['bus']) }
  const nested = await build_session_services(prepared_of({}, { context: nested_context }))
  assert.equal(nested.ok, true)
  assert.equal(dbus_row(nested.rows).mode, 'inherit')
  assert.equal(dbus_row(nested.rows).manager, 'host')
})

await test('legacy component resolution supports builtin, external, disabled and inherit', () => {
  const context = (extra = {}) => ({
    binaries: new Set(),
    bundle: {},
    sockets: new Set(),
    env: {},
    nested: false,
    ...extra,
  })
  assert.equal(resolve(COMPONENTS.dbus, context()).mode, MODES.BUILTIN)
  assert.equal(
    resolve(COMPONENTS.dbus, context({ nested: true, env: { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/h/bus' } })).mode,
    MODES.INHERIT,
  )
  assert.equal(resolve(COMPONENTS.dbus, context({ prefer: 'inherit' })).mode, MODES.INHERIT)
  assert.equal(
    resolve(
      COMPONENTS.dbus,
      context({ services: { dbus: 'builtin' }, nested: true, env: { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/h/bus' } }),
    ).mode,
    MODES.BUILTIN,
  )
  const external = resolve(
    COMPONENTS.dbus,
    context({ services: { dbus: 'external' }, binaries: new Set(['dbus-daemon']) }),
  )
  assert.equal(external.mode, MODES.SYSTEM)
  assert.equal(external.binary, 'dbus-daemon')
  assert.equal(resolve(COMPONENTS.dbus, context({ services: { dbus: 'off' } })).mode, MODES.DISABLED)
  assert.equal(resolve(COMPONENTS.dbus, context({ prefer: 'off' })).mode, MODES.DISABLED)
  const env = component_env([{ id: 'dbus', mode: MODES.BUILTIN }], '/run/dominus')
  assert.equal(env.DBUS_SESSION_BUS_ADDRESS, 'unix:path=/run/dominus/bus')
})

await test('a non-fatal dbus failure leaves the session server running and receives NOTIFY_SOCKET', async () => {
  const server = normalize({
    name: 'server',
    scope: 'session',
    kind: 'session',
    exec: { binary: '/bin/true' },
    ready: 'immediate',
  })
  const dbus = normalize({
    ...BY_NAME.dbus,
    exec: { builtin: 'dbus' },
    ready: 'notify',
    readyTimeoutSec: 1,
    restart: 'no',
  })
  assert.equal(server.ok, true)
  assert.equal(dbus.ok, true)
  const plan = build_plan([server.definition, dbus.definition], { known: [server.definition, dbus.definition] })
  assert.equal(plan.ok, true, JSON.stringify(plan.errors))
  const spawned = []
  const children = new Map()
  let dbus_spawns = 0
  const supervisor = create_supervisor(plan, {
    roots: ROOTS,
    session_id: 'test',
    clock: null,
    sweep: false,
    control: false,
    bind_sockets: false,
    bind_notify: false,
    rotate_log: false,
    write_state: async () => {},
    ensure_dir: async () => {},
    spawn: async (unit, context) => {
      spawned.push({ name: unit.name, context })
      if (unit.name === 'dbus') {
        dbus_spawns += 1
        if (dbus_spawns === 1) return new Error('dbus failed to spawn')
      }
      const child = fake_child(900 + spawned.length)
      children.set(unit.name, child)
      return child
    },
  })
  const started = await supervisor.start()
  assert.equal(started.ok, false)
  assert.deepEqual(started.failed, ['dbus'])
  assert.equal(supervisor.records().server.active, 'active')
  assert.equal(supervisor.records().dbus.active, 'failed')
  assert.equal(supervisor.records().dbus.lastError, 'spawn-failed')
  const dbus_context = spawned.find((item) => item.name === 'dbus').context
  assert.equal(dbus_context.env.NOTIFY_SOCKET, `${ROOTS.runtime}/notify/dbus.sock`)
  assert.equal(dbus_context.env.DOMINUX_SERVICE, 'dbus')
  assert.equal(dbus_context.env.DOMINUX_RUNTIME_DIR, ROOTS.runtime)
  await supervisor.stop()
  await flush_microtasks()
})
