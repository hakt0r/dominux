import { assert, test } from 'test:runner'
import { normalize, normalize_all } from '../src/service/definition.js'
import {
  scope_roots,
  service_environment,
  service_log_file,
  service_runtime_dir,
  service_state_dir,
} from '../src/service/settings.js'

const base = (extra = {}) => ({ name: 'demo', scope: 'session', exec: { binary: 'true' }, ...extra })

const ok = (raw) => {
  const result = normalize(raw)
  assert.equal(result.ok, true, result.errors ? JSON.stringify(result.errors) : '')
  return result.definition
}

const error_fields = (raw) => {
  const result = normalize(raw)
  assert.equal(result.ok, false)
  return result.errors.map((item) => item.field)
}

await test('definition defaults cover the schema table', () => {
  const definition = ok(base())
  assert.equal(definition.description, 'demo')
  assert.equal(definition.kind, 'daemon')
  assert.deepEqual(definition.provides, [])
  assert.equal(definition.exec.binary, 'true')
  assert.deepEqual(definition.exec.args, [])
  assert.equal(definition.component, null)
  assert.equal(definition.inherit, 'nested')
  assert.equal(definition.prefer, 'system')
  assert.deepEqual(definition.requires, [])
  assert.deepEqual(definition.wants, [])
  assert.deepEqual(definition.after, [])
  assert.deepEqual(definition.before, [])
  assert.deepEqual(definition.conflicts, [])
  assert.deepEqual(definition.sockets, [])
  assert.equal(definition.ready, 'immediate')
  assert.equal(definition.readyName, null)
  assert.equal(definition.readyBus, 'session')
  assert.equal(definition.readyTimeoutSec, 30)
  assert.equal(definition.restart, 'on-failure')
  assert.equal(definition.restartSec, 1)
  assert.deepEqual(definition.backoff, { initialMs: 500, factor: 2, maxMs: 8000 })
  assert.deepEqual(definition.startLimit, { count: 5, intervalSec: 10 })
  assert.equal(definition.stableSec, 60)
  assert.equal(definition.stopTimeoutSec, 5)
  assert.equal(definition.killSignal, 'SIGTERM')
  assert.equal(definition.watchdogSec, 0)
  assert.deepEqual(definition.env, {})
  assert.deepEqual(definition.envFile, [])
  assert.equal(definition.runtimeDir, 'services/demo')
  assert.equal(definition.stateDir, 'demo')
  assert.equal(definition.user, null)
  assert.equal(definition.group, null)
  assert.deepEqual(definition.groups, [])
  assert.deepEqual(definition.capabilities, [])
  assert.deepEqual(definition.devices, [])
  assert.deepEqual(definition.cgroup, {})
  assert.equal(definition.log, 'auto')
  assert.equal(definition.health, null)
  assert.equal(definition.fatal, false)
  assert.deepEqual(definition.enabledBy, [])
  assert.equal(definition.traceable, false)
})

await test('builtin, oneshot and socket defaults follow the schema', () => {
  const builtin = ok({
    name: 'dbus',
    scope: 'session',
    exec: { builtin: 'dbus' },
    sockets: [{ name: 'bus', path: 'bus' }],
  })
  assert.equal(builtin.prefer, 'builtin')
  assert.equal(builtin.ready, 'notify')
  assert.deepEqual(builtin.sockets, [{
    name: 'bus',
    path: 'bus',
    mode: 0o600,
    accept: false,
    activation: 'eager',
    type: 'unix-stream',
  }])
  const external = ok(base({ sockets: [{ name: 'ctl', path: 'ctl' }] }))
  assert.equal(external.ready, 'socket')
  const oneshot = ok(base({ kind: 'oneshot' }))
  assert.equal(oneshot.restart, 'no')
  const session = ok(base({ kind: 'session' }))
  assert.equal(session.fatal, true)
  const inproc = ok({
    name: 'wayland',
    scope: 'session',
    kind: 'inproc',
    exec: null,
    ready: 'immediate',
    restart: 'no',
  })
  assert.equal(inproc.exec, null)
})

await test('bad identity, scope, kind and enum values are error values', () => {
  assert.ok(error_fields(base({ name: 'Bad_Name' })).includes('name'))
  assert.ok(error_fields(base({ scope: 'global' })).includes('scope'))
  assert.ok(error_fields(base({ kind: 'worker' })).includes('kind'))
  assert.ok(error_fields(base({ ready: 'maybe' })).includes('ready'))
  assert.ok(error_fields(base({ restart: 'sometimes' })).includes('restart'))
  assert.ok(error_fields(base({ killSignal: 'TERM' })).includes('killSignal'))
  assert.ok(error_fields(base({ prefer: 'moon' })).includes('prefer'))
  assert.ok(error_fields(base({ log: 'syslog' })).includes('log'))
  const result = normalize({ name: 'demo', exec: { binary: 'true' } })
  assert.ok(result.errors.some((item) => item.field === 'scope'))
})

await test('socket validation rejects accept:true, duplicates, bad modes and .. paths', () => {
  assert.ok(
    error_fields(base({ sockets: [{ name: 'a', path: 'a', accept: true }] })).some((field) => field.includes('accept')),
  )
  assert.ok(error_fields(base({ sockets: [{ name: 'a', path: 'a' }, { name: 'a', path: 'b' }] })).includes('sockets'))
  assert.ok(error_fields(base({ sockets: [{ name: 'a', path: 'a' }, { name: 'b', path: 'a' }] })).includes('sockets'))
  assert.ok(error_fields(base({ sockets: [{ name: 'a', path: '../a' }] })).some((field) => field.includes('path')))
  assert.ok(
    error_fields(base({ sockets: [{ name: 'a', path: 'a', mode: 'nope' }] })).some((field) => field.includes('mode')),
  )
  assert.ok(
    error_fields(base({ sockets: [{ name: 'a', path: 'a', activation: 'when-ready' }] })).some((field) =>
      field.includes('activation')
    ),
  )
  assert.equal(normalize(base({ sockets: [{ name: 'a', path: '/run/abs' }] })).ok, true)
})

await test('path validation rejects .. in relative runtimeDir, stateDir and ready paths', () => {
  assert.ok(error_fields(base({ runtimeDir: '../x' })).includes('runtimeDir'))
  assert.ok(error_fields(base({ stateDir: 'a/../b' })).includes('stateDir'))
  assert.ok(error_fields(base({ ready: 'path:../x' })).includes('ready'))
  assert.deepEqual(ok(base({ runtimeDir: '/run/abs', stateDir: '/var/lib/abs' })).runtimeDir, '/run/abs')
})

await test('scope restrictions reject privileges on session and user scopes', () => {
  for (const scope of ['session', 'user']) {
    assert.ok(error_fields(base({ scope, user: 'alice' })).includes('user'))
    assert.ok(error_fields(base({ scope, group: 'wheel' })).includes('group'))
    assert.ok(error_fields(base({ scope, groups: ['audio'] })).includes('groups'))
    assert.ok(error_fields(base({ scope, capabilities: ['CAP_NET_BIND_SERVICE'] })).includes('capabilities'))
  }
  const system = ok({
    name: 'bluetooth',
    scope: 'system',
    exec: { builtin: 'bluetooth' },
    user: 'root',
    group: 'root',
    groups: ['audio'],
    capabilities: ['CAP_NET_ADMIN', 'CAP_NET_BIND_SERVICE'],
  })
  assert.equal(system.user, 'root')
  assert.deepEqual(system.capabilities, ['CAP_NET_ADMIN', 'CAP_NET_BIND_SERVICE'])
  assert.ok(error_fields(base({ capabilities: ['notacap'] })).includes('capabilities'))
  assert.ok(error_fields(base({ scope: 'user', kind: 'session' })).includes('fatal'))
})

await test('exec validation requires builtin or binary and checks worker keys', () => {
  assert.ok(error_fields({ name: 'demo', scope: 'session' }).includes('exec'))
  assert.ok(error_fields(base({ exec: { builtin: 'no-such-worker' } })).includes('exec.builtin'))
  assert.ok(error_fields(base({ exec: {} })).includes('exec'))
  assert.ok(error_fields(base({ exec: { builtin: 'dbus', binary: 'dbus-daemon' } })).includes('exec'))
  assert.ok(error_fields({ name: 'demo', scope: 'session', kind: 'inproc', exec: { binary: 'x' } }).includes('exec'))
  const builtin = ok(base({ exec: { builtin: 'dbus' } }))
  assert.deepEqual(builtin.exec, { builtin: 'dbus' })
})

await test('unknown fields warn but do not fail', () => {
  const result = normalize(base({ mystery: 1 }))
  assert.equal(result.ok, true)
  assert.deepEqual(result.warnings.map((item) => item.field), ['mystery'])
  const batch = normalize_all([base(), base({ name: 'other', engine: 'x' })])
  assert.equal(batch.ok, true)
  assert.equal(batch.warnings.length, 1)
})

await test('settings resolve scope roots and expand service environment', () => {
  const session = scope_roots({
    scope: 'session',
    session_id: 'dominux-1',
    state: '/state',
    xdg_runtime_dir: '/run/user/1000',
  })
  assert.equal(session.runtime, '/run/user/1000/dominux/sessions/dominux-1')
  assert.equal(session.state, '/state/service/dominux-1')
  assert.equal(session.log, '/state/logs/dominux-1')
  const user = scope_roots({ scope: 'user', state: '/state', xdg_runtime_dir: '/run/user/1000' })
  assert.equal(user.runtime, '/run/user/1000/dominux')
  assert.equal(user.state, '/state')
  assert.equal(user.log, '/state/logs')
  const system = scope_roots({ scope: 'system' })
  assert.deepEqual([system.runtime, system.state, system.log], ['/run/dominux', '/var/lib/dominux', '/var/log/dominux'])
  const audio = ok({
    name: 'audio',
    scope: 'session',
    exec: { builtin: 'audio' },
    env: { PULSE_RUNTIME_PATH: '{runtime}/pulse', PULSE_STATE: '{state}' },
  })
  const env = service_environment(audio, session, { session_id: 'dominux-1' })
  assert.equal(env.PULSE_RUNTIME_PATH, '/run/user/1000/dominux/sessions/dominux-1/pulse')
  assert.equal(env.PULSE_STATE, '/state/service/dominux-1/audio')
  assert.equal(env.DOMINUX_RUNTIME_DIR, '/run/user/1000/dominux/sessions/dominux-1')
  assert.equal(env.DOMINUX_SERVICE_STATE_DIR, '/state/service/dominux-1/audio')
  assert.equal(env.DOMINUX_SESSION_ID, 'dominux-1')
  assert.equal(env.NOTIFY_SOCKET, '/run/user/1000/dominux/sessions/dominux-1/notify/audio.sock')
  assert.equal(service_runtime_dir(audio, session), '/run/user/1000/dominux/sessions/dominux-1/services/audio')
  assert.equal(service_state_dir(audio, session), '/state/service/dominux-1/audio')
  assert.equal(service_log_file(audio, session), '/state/logs/dominux-1/audio.log')
})

await test('external audio helpers isolate their session runtime and state paths', () => {
  const session = scope_roots({
    scope: 'session',
    session_id: 'dominux-1',
    state: '/state',
    xdg_runtime_dir: '/run/user/1000',
  })
  const wireplumber = ok({
    name: 'audio-session',
    scope: 'session',
    exec: { binary: 'wireplumber' },
    env: { XDG_STATE_HOME: '{state}' },
  })
  const wireplumber_env = service_environment(wireplumber, session, { session_id: 'dominux-1' })
  assert.equal(wireplumber_env.XDG_STATE_HOME, '/state/service/dominux-1/audio-session')
  const pulse = ok({
    name: 'audio-pulse',
    scope: 'session',
    exec: { binary: 'pipewire-pulse' },
    env: { XDG_RUNTIME_DIR: '{runtime}', XDG_STATE_HOME: '{state}' },
  })
  const pulse_env = service_environment(pulse, session, { session_id: 'dominux-1' })
  assert.equal(pulse_env.XDG_RUNTIME_DIR, '/run/user/1000/dominux/sessions/dominux-1')
  assert.equal(pulse_env.XDG_STATE_HOME, '/state/service/dominux-1/audio-pulse')
})
