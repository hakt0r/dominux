import { test, assert } from 'test:runner'
import { list_rows, plan_entries, status_entries, run } from '../tools/cli/subsystem.js'

const CATALOG = Object.freeze([
  { name: 'server', description: 'server', scope: 'session', kind: 'session', exec: { binary: 'dominux-server' }, enabledBy: ['dominux'], ready: 'immediate', fatal: true },
  { name: 'dbus', description: 'bus', scope: 'session', kind: 'daemon', exec: { builtin: 'dbus' }, provides: ['dbus'], sockets: [{ name: 'bus', path: 'bus' }], enabledBy: ['dominux'], ready: 'notify' },
  { name: 'audio', description: 'sound', scope: 'session', kind: 'daemon', exec: { builtin: 'audio' }, provides: ['pulse'], wants: ['dbus'], after: ['dbus'], enabledBy: ['dominux'], ready: 'notify' },
  { name: 'mesh', description: 'mesh', scope: 'user', kind: 'daemon', exec: { builtin: 'mesh' }, enabledBy: [], ready: 'immediate' },
])

const CONTEXT = Object.freeze({
  profile: 'dominux',
  enabled: new Set(['server', 'dbus', 'audio']),
  binaries: new Set(),
  paths: new Set(),
  bundle: {},
  sockets: new Set(),
  env: {},
  nested: false,
})

const STATE = Object.freeze({
  version: 1,
  session: 'dominux-1',
  manager: 'session',
  units: {
    dbus: { name: 'dbus', active: 'active', sub: 'running', pid: 4321, manager: 'session', restarts: 0, lastError: null, exitCode: null, exitSignal: null, ready: true, healthy: true, sockets: ['bus'], unitPath: null, scope: 'session', description: 'bus', since: 1, readyAt: 1, mainPid: 4321 },
  },
})

const base_deps = (extra = {}) => ({ catalog: CATALOG, context: CONTEXT, state: STATE, ...extra })

const capture = async (fn) => {
  const original_log = console.log
  const original_error = console.error
  const stdout = []
  const stderr = []
  console.log = (...args) => stdout.push(args.join(' '))
  console.error = (...args) => stderr.push(args.join(' '))
  try {
    const code = await fn()
    return { code, stdout, stderr }
  } finally {
    console.log = original_log
    console.error = original_error
  }
}

await test('list rows carry catalog resolution, enabled state and live status', () => {
  const rows = list_rows(base_deps())
  assert.deepEqual(rows.map((row) => row.name), ['server', 'dbus', 'audio', 'mesh'])
  const dbus = rows.find((row) => row.name === 'dbus')
  assert.equal(dbus.mode, 'builtin')
  assert.equal(dbus.enabled, true)
  assert.equal(dbus.active, 'active')
  assert.equal(dbus.sub, 'running')
  assert.equal(dbus.manager, 'session')
  assert.deepEqual(dbus.sockets, ['bus'])
  const mesh = rows.find((row) => row.name === 'mesh')
  assert.equal(mesh.mode, 'disabled')
  assert.equal(mesh.enabled, false)
  assert.equal(mesh.manager, null)
})

await test('list --json prints the same rows as JSON', async () => {
  const result = await capture(() => run(['list', '--json'], { json: true }, base_deps()))
  assert.equal(result.code, 0)
  const parsed = JSON.parse(result.stdout.join('\n'))
  assert.deepEqual(parsed.map((row) => row.name), ['server', 'dbus', 'audio', 'mesh'])
  assert.equal(parsed.find((row) => row.name === 'audio').mode, 'builtin')
})

await test('status falls back control socket -> systemd -> services.json -> catalog', async () => {
  const control = { status: async () => ({ name: 'dbus', active: 'active', sub: 'control', pid: 1, manager: 'session' }) }
  const systemd = { status: async () => ({ name: 'dbus', active: 'active', sub: 'systemd', pid: 2, manager: 'systemd' }) }
  const first = await status_entries(['dbus'], base_deps({ control, systemd }))
  assert.equal(first.records[0].sub, 'control')
  const second = await status_entries(['dbus'], base_deps({ control: null, systemd }))
  assert.equal(second.records[0].sub, 'systemd')
  const third = await status_entries(['dbus'], base_deps())
  assert.equal(third.records[0].pid, 4321)
  const fourth = await status_entries(['audio'], base_deps())
  assert.equal(fourth.records[0].name, 'audio')
  assert.equal(fourth.records[0].active, 'inactive')
  assert.equal(fourth.records[0].manager, 'session')
})

await test('status reports enabled units by default and unknown names exit 1', async () => {
  const all = await status_entries([], base_deps())
  assert.deepEqual(all.records.map((record) => record.name), ['server', 'dbus', 'audio'])
  const unknown = await status_entries(['ghost'], base_deps())
  assert.deepEqual(unknown.unknown, ['ghost'])
  const result = await capture(() => run(['status', 'ghost'], {}, base_deps()))
  assert.equal(result.code, 1)
  assert.ok(result.stderr.join('\n').includes('unknown service unit ghost'))
  const json = await capture(() => run(['status', 'dbus', '--json'], { json: true }, base_deps()))
  assert.equal(json.code, 0)
  const parsed = JSON.parse(json.stdout.join('\n'))
  assert.equal(parsed.length, 1)
  assert.equal(parsed[0].pid, 4321)
})

await test('plan orders enabled units and reports deps, mode, manager and sockets', async () => {
  const result = plan_entries(base_deps())
  assert.equal(result.ok, true, JSON.stringify(result.errors))
  assert.deepEqual(result.order, ['server', 'dbus', 'audio'])
  const audio = result.units.find((unit) => unit.name === 'audio')
  assert.equal(audio.mode, 'builtin')
  assert.equal(audio.manager, 'session')
  assert.deepEqual(audio.wants, ['dbus'])
  assert.deepEqual(audio.after, ['dbus'])
  const dbus = result.units.find((unit) => unit.name === 'dbus')
  assert.deepEqual(dbus.sockets.map((socket) => socket.path), ['bus'])
  const printed = await capture(() => run(['plan', '--json'], { json: true }, base_deps()))
  assert.equal(printed.code, 0)
  const parsed = JSON.parse(printed.stdout.join('\n'))
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.order, ['server', 'dbus', 'audio'])
})

await test('plan errors (cycles) exit 2', async () => {
  const cycle_catalog = [
    { name: 'a', description: 'a', scope: 'session', kind: 'daemon', exec: { builtin: 'dbus' }, enabledBy: ['dominux'], after: ['b'], ready: 'immediate' },
    { name: 'b', description: 'b', scope: 'session', kind: 'daemon', exec: { builtin: 'audio' }, enabledBy: ['dominux'], after: ['a'], ready: 'immediate' },
  ]
  const context = { ...CONTEXT, enabled: new Set(['a', 'b']) }
  const result = await capture(() => run(['plan'], {}, { catalog: cycle_catalog, context, state: { units: {} } }))
  assert.equal(result.code, 2)
  assert.ok(result.stderr.join('\n').includes('dependency cycle'))
})

await test('unknown verb exits 2', async () => {
  const result = await capture(() => run(['bogus'], {}, base_deps()))
  assert.equal(result.code, 2)
  assert.ok(result.stderr.join('\n').includes('unknown subsystem verb bogus'))
})

await test('status prefers D-Bus, then falls back to control, systemd and services.json', async () => {
  const from_dbus = { name: 'dbus', active: 'active', sub: 'dbus', pid: 9, manager: 'session', healthy: true }
  const dbus = { get_unit: async (name) => (name === 'dbus' ? from_dbus : Object.assign(new Error('unknown'), { code: 'unknown-unit' })) }
  const control = { status: async () => ({ name: 'dbus', active: 'active', sub: 'control', pid: 1, manager: 'session' }) }
  const systemd = { status: async () => ({ name: 'dbus', active: 'active', sub: 'systemd', pid: 2, manager: 'systemd' }) }
  const first = await status_entries(['dbus'], base_deps({ dbus, control, systemd }))
  assert.equal(first.records[0].sub, 'dbus')
  assert.equal(first.records[0].healthy, true)
  const failing = { get_unit: async () => Object.assign(new Error('unknown'), { code: 'unknown-unit' }) }
  const second = await status_entries(['dbus'], base_deps({ dbus: failing, control, systemd }))
  assert.equal(second.records[0].sub, 'control')
  const third = await status_entries(['dbus'], base_deps({ dbus: failing, control: null, systemd }))
  assert.equal(third.records[0].sub, 'systemd')
  const unknown = await status_entries(['dbus'], base_deps({ dbus: failing }))
  assert.equal(unknown.records[0].pid, 4321)
})

await test('status asks D-Bus for its unit list when no names are given', async () => {
  const dbus = {
    list_units: async () => ['dbus', 'mesh'],
    get_unit: async (name) => ({ name, active: 'active', sub: name === 'mesh' ? 'mesh' : 'dbus', pid: 10, manager: 'session' }),
  }
  const result = await status_entries([], base_deps({ dbus }))
  const names = result.records.map((record) => record.name)
  assert.ok(names.includes('mesh'))
  assert.equal(result.records.find((record) => record.name === 'mesh').sub, 'mesh')
})

await test('log routes systemd units through journalctl for user and system scopes', async () => {
  const context = {
    ...CONTEXT,
    systemd_reachable: true,
    systemd_units: new Set(['dominux-dbus.service']),
    systemd_enabled: new Set(['dominux-dbus.service']),
    uid: 1000,
  }
  const calls = []
  const journalctl = async (argv, meta) => {
    calls.push({ argv, meta })
    return { success: true, stdout: 'journal-line\n' }
  }
  const result = await capture(() => run(['log', 'dbus', '-n', '3'], { n: '3' }, base_deps({ context, journalctl })))
  assert.equal(result.code, 0, result.stderr.join('\n'))
  assert.ok(result.stdout.join('\n').includes('journal-line'))
  assert.deepEqual(calls[0].argv, ['journalctl', '--user', '-u', 'dominux-dbus.service', '-n', '3'])
  assert.equal(calls[0].meta.name, 'dbus')
  assert.equal(calls[0].meta.scope, 'user')

  const system_catalog = [
    ...CATALOG,
    { name: 'bluetooth', description: 'bt', scope: 'system', kind: 'daemon', exec: { builtin: 'bluetooth' }, enabledBy: ['dominux'], ready: 'immediate' },
  ]
  const system_context = {
    ...CONTEXT,
    enabled: new Set(['bluetooth']),
    systemd_reachable: true,
    systemd_reachable_by_scope: { user: false, system: true },
    systemd_units: new Set(['dominux-bluetooth.service']),
    systemd_enabled: new Set(['dominux-bluetooth.service']),
    uid: 1000,
  }
  calls.length = 0
  const system_result = await capture(() => run(['log', 'bluetooth'], { n: '4', sudo: false }, {
    catalog: system_catalog, context: system_context, state: { units: {} }, journalctl, sudo: false,
  }))
  assert.equal(system_result.code, 0, system_result.stderr.join('\n'))
  assert.deepEqual(calls[0].argv, ['journalctl', '-u', 'dominux-bluetooth.service', '-n', '4'])
  assert.equal(calls[0].meta.scope, 'system')
})

await test('log and mutations reject host/in-server managed services as not-managable', async () => {
  const inherited = { ...CONTEXT, nested: true, env: { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/host/bus' } }
  const context = { ...inherited, enabled: new Set(['dbus', 'server', 'audio']) }
  const logged = await capture(() => run(['log', 'dbus'], {}, base_deps({ context })))
  assert.equal(logged.code, 1)
  assert.ok(logged.stderr.join('\n').includes('not-managable'))
  const started = await capture(() => run(['start', 'dbus'], {}, base_deps({ context })))
  assert.equal(started.code, 1)
  assert.ok(started.stderr.join('\n').includes('not-managable'))
})

await test('start/stop/restart route systemd services through systemctl', async () => {
  const context = {
    ...CONTEXT,
    systemd_reachable: true,
    systemd_units: new Set(['dominux-dbus.service']),
    systemd_enabled: new Set(['dominux-dbus.service']),
    uid: 1000,
  }
  const calls = []
  const runner = async (argv) => {
    calls.push(argv)
    return { success: true, stdout: '', stderr: '' }
  }
  for (const verb of ['start', 'stop', 'restart']) {
    calls.length = 0
    const result = await capture(() => run([verb, 'dbus'], {}, base_deps({ context, run: runner })))
    assert.equal(result.code, 0, result.stderr.join('\n'))
    assert.deepEqual(calls.find((argv) => argv.includes(verb)), ['systemctl', '--user', verb, 'dominux-dbus.service'])
  }
})

await test('system-scope mutations need root and hint at the system manager', async () => {
  const system_catalog = [
    ...CATALOG,
    { name: 'bluetooth', description: 'bt', scope: 'system', kind: 'daemon', exec: { builtin: 'bluetooth' }, enabledBy: ['dominux'], ready: 'immediate' },
  ]
  const context = { ...CONTEXT, enabled: new Set(['bluetooth']), uid: 1000 }
  const result = await capture(() => run(['start', 'bluetooth'], {}, {
    catalog: system_catalog, context, state: { units: {} }, uid: 1000,
  }))
  assert.equal(result.code, 1)
  assert.ok(result.stderr.join('\n').includes('subsystem install --scope=system'))
})

await test('mutations fall back to D-Bus when the control socket is absent', async () => {
  const root = `/tmp/dominux-subsystem-dbus-${Date.now()}`
  const record = { name: 'dbus', active: 'active', sub: 'running', pid: 7, manager: 'session' }
  const calls = []
  const dbus = {
    start_unit: async (name) => { calls.push(['start', name]); return record },
    restart_unit: async (name) => { calls.push(['restart', name]); return { ...record, restarts: 1 } },
  }
  const result = await capture(() => run(['restart', 'dbus'], {}, base_deps({ runtime: `${root}/none`, dbus })))
  assert.equal(result.code, 0, result.stderr.join('\n'))
  assert.ok(result.stdout.join('\n').includes('dbus'))
  assert.deepEqual(calls, [['restart', 'dbus']])
})

await test('the doctor verb renders the service rows and returns their status', async () => {
  const result = await capture(() => run(['doctor', '--json'], { json: true }, base_deps({
    manager: { reachable: false, state: 'unavailable' },
    services: { dbus: { active: 'active' } },
    sockets: [],
    identity: { uid: 1000 }, caps: [], groups: [], devices: [],
    cgroup: { available: false, mode: 'none' },
    definitions: [CATALOG[1]], files: {},
  })))
  assert.equal(result.code, 0, result.stderr.join('\n'))
  const rows = JSON.parse(result.stdout.join('\n'))
  assert.deepEqual(rows.map((row) => row.name), [
    'service-manager', 'services', 'service-sockets', 'caps-devices', 'cgroups', 'unit-drift',
  ])
  assert.ok(rows.every((row) => row.ok))
})
