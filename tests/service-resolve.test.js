import { assert, test } from 'test:runner'
import { BY_NAME } from '../tools/service/catalog/index.js'
import { helper_definitions, MODES, resolve_service } from '../tools/service/resolve.js'

const base_context = (extra = {}) => ({
  profile: 'dominux',
  nested: false,
  binaries: new Set(),
  paths: new Set(),
  bundle: {},
  sockets: new Set(),
  live_sockets: new Set(),
  env: {},
  services: {},
  runtime: '/run/session',
  ...extra,
})

const resolve = (name, extra = {}) => resolve_service(BY_NAME[name], base_context(extra))

await test('prefer order resolves builtin, system, bundle and missing modes', () => {
  assert.equal(resolve('dbus').mode, MODES.BUILTIN)
  const system = resolve('dbus', { services: { dbus: 'system' }, binaries: new Set(['dbus-daemon']) })
  assert.equal(system.mode, MODES.SYSTEM)
  assert.equal(system.binary, 'dbus-daemon')
  assert.ok(system.exec.args.includes('unix:path=/run/session/bus'))
  const wm = resolve('wm', { bundle: { 'wm/i3': '/bundle/wm/i3' } })
  assert.equal(wm.mode, MODES.BUNDLE)
  assert.equal(wm.binary, '/bundle/wm/i3')
  const missing = resolve('wm')
  assert.equal(missing.mode, MODES.MISSING)
  assert.equal(missing.manager, null)
})

await test('explicit overrides disable and force modes', () => {
  const off = resolve('dbus', { services: { dbus: 'off' } })
  assert.equal(off.mode, MODES.DISABLED)
  assert.equal(off.enabled, false)
  assert.equal(off.reason, 'off')
  const forced = resolve('dbus', { services: { dbus: 'builtin' }, binaries: new Set(['dbus-daemon']) })
  assert.equal(forced.mode, MODES.BUILTIN)
  const disabled_by_profile = resolve_service(BY_NAME.mesh, base_context({ profile: 'minimal' }))
  assert.equal(disabled_by_profile.mode, MODES.DISABLED)
  assert.equal(disabled_by_profile.reason, 'not-enabled')
})

await test('nested inherit requires an alive host contract', () => {
  const by_env = resolve('dbus', { nested: true, env: { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/host/bus' } })
  assert.equal(by_env.mode, MODES.INHERIT)
  assert.equal(by_env.host, 'env')
  assert.equal(by_env.manager, 'host')
  const by_socket = resolve('audio', { nested: true, sockets: new Set(['pipewire-0']) })
  assert.equal(by_socket.mode, MODES.INHERIT)
  assert.equal(by_socket.host, 'socket')
  const host_stack = resolve('audio', { nested: false, sockets: new Set(['pipewire-0']) })
  assert.equal(host_stack.mode, MODES.INHERIT)
  assert.equal(host_stack.host, 'socket')
  const forced_system = resolve('audio', {
    sockets: new Set(['pipewire-0']),
    services: { audio: 'system' },
    binaries: new Set(['pipewire']),
  })
  assert.equal(forced_system.mode, MODES.SYSTEM)
  const not_nested = resolve('dbus', { nested: false, env: { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/host/bus' } })
  assert.notEqual(not_nested.mode, MODES.INHERIT)
  assert.equal(not_nested.mode, MODES.BUILTIN)
  const forced = resolve('dbus', { nested: false, services: { dbus: 'inherit' } })
  assert.equal(forced.mode, MODES.INHERIT)
  assert.equal(forced.host, 'forced')
})

await test('host inherit checks owned bus names and live absolute sockets', () => {
  const bluez = resolve('bluetooth', { enabled: new Set(['bluetooth']), names: new Set(['org.bluez']) })
  assert.equal(bluez.mode, MODES.INHERIT)
  assert.equal(bluez.host, 'name:org.bluez')
  const system_bus = resolve('dbus-system', {
    enabled: new Set(['dbus-system']),
    live_sockets: new Set(['/run/dbus/system_bus_socket']),
  })
  assert.equal(system_bus.mode, MODES.INHERIT)
  assert.equal(system_bus.host, 'socket')
  const session_env_only = resolve('dbus-system', {
    enabled: new Set(['dbus-system']),
    env: { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1/bus' },
  })
  assert.equal(session_env_only.mode, MODES.BUILTIN)
  const notify = resolve('notify', { names: new Set(['org.freedesktop.Notifications']) })
  assert.equal(notify.mode, MODES.INHERIT)
  assert.equal(notify.host, 'name:org.freedesktop.Notifications')
})

await test('external audio selects pipewire or pulseaudio args and expands helpers', () => {
  const pipewire = resolve('audio', { services: { audio: 'system' }, binaries: new Set(['pipewire']) })
  assert.equal(pipewire.mode, MODES.SYSTEM)
  assert.equal(pipewire.binary, 'pipewire')
  assert.equal(pipewire.definition.ready, 'path:pipewire-0')
  assert.equal(pipewire.definition.health.path, 'pipewire-0')
  const context = base_context({ binaries: new Set(['pipewire', 'wireplumber', 'pipewire-pulse']) })
  const helpers = helper_definitions(pipewire.definition, pipewire, context)
  assert.deepEqual(helpers.map((helper) => helper.name), ['audio-session', 'audio-pulse'])
  assert.deepEqual(helpers[0].env, { XDG_STATE_HOME: '{state}' })
  assert.deepEqual(helpers[1].env, { XDG_RUNTIME_DIR: '{runtime}', XDG_STATE_HOME: '{state}' })
  const pulse = resolve('audio', { services: { audio: 'system' }, binaries: new Set(['pulseaudio']) })
  assert.equal(pulse.binary, 'pulseaudio')
  assert.equal(pulse.definition.ready, 'path:pulse/native')
  assert.ok(pulse.exec.args.includes('--daemonize=no'))
  const builtin = resolve('audio', { services: { audio: 'builtin' } })
  assert.equal(builtin.mode, MODES.BUILTIN)
  assert.equal(builtin.definition.ready, 'notify')
  assert.equal(builtin.definition.health.path, 'pulse/native')
  assert.deepEqual(
    helper_definitions(pulse.definition, pulse, base_context({ binaries: new Set(['wireplumber']) })),
    [],
  )
})

await test('wayland is inproc only when the server enables it', () => {
  const off = resolve('wayland')
  assert.equal(off.mode, MODES.DISABLED)
  const on = resolve('wayland', { wayland: true })
  assert.equal(on.mode, MODES.BUILTIN)
  assert.equal(on.manager, 'in-server')
})
