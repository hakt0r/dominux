import { assert, test } from 'test:runner'
import { run } from '../tools/cli/subsystem.js'
import { base_deps, capture, CATALOG, CONTEXT } from './subsystem-cli-helpers.js'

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
    {
      name: 'bluetooth',
      description: 'bt',
      scope: 'system',
      kind: 'daemon',
      exec: { builtin: 'bluetooth' },
      enabledBy: ['dominux'],
      ready: 'immediate',
    },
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
  const system_result = await capture(() =>
    run(['log', 'bluetooth'], { n: '4', sudo: false }, {
      catalog: system_catalog,
      context: system_context,
      state: { units: {} },
      journalctl,
      sudo: false,
    })
  )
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
    {
      name: 'bluetooth',
      description: 'bt',
      scope: 'system',
      kind: 'daemon',
      exec: { builtin: 'bluetooth' },
      enabledBy: ['dominux'],
      ready: 'immediate',
    },
  ]
  const context = { ...CONTEXT, enabled: new Set(['bluetooth']), uid: 1000 }
  const result = await capture(() =>
    run(['start', 'bluetooth'], {}, {
      catalog: system_catalog,
      context,
      state: { units: {} },
      uid: 1000,
    })
  )
  assert.equal(result.code, 1)
  assert.ok(result.stderr.join('\n').includes('subsystem install --scope=system'))
})

await test('mutations fall back to D-Bus when the control socket is absent', async () => {
  const root = `/tmp/dominux-subsystem-dbus-${Date.now()}`
  const record = { name: 'dbus', active: 'active', sub: 'running', pid: 7, manager: 'session' }
  const calls = []
  const dbus = {
    start_unit: async (name) => {
      calls.push(['start', name])
      return record
    },
    restart_unit: async (name) => {
      calls.push(['restart', name])
      return { ...record, restarts: 1 }
    },
  }
  const result = await capture(() => run(['restart', 'dbus'], {}, base_deps({ runtime: `${root}/none`, dbus })))
  assert.equal(result.code, 0, result.stderr.join('\n'))
  assert.ok(result.stdout.join('\n').includes('dbus'))
  assert.deepEqual(calls, [['restart', 'dbus']])
})

await test('the doctor verb renders the service rows and returns their status', async () => {
  const result = await capture(() =>
    run(
      ['doctor', '--json'],
      { json: true },
      base_deps({
        manager: { reachable: false, state: 'unavailable' },
        services: { dbus: { active: 'active' } },
        sockets: [],
        identity: { uid: 1000 },
        caps: [],
        groups: [],
        devices: [],
        cgroup: { available: false, mode: 'none' },
        definitions: [CATALOG[1]],
        files: {},
      }),
    )
  )
  assert.equal(result.code, 0, result.stderr.join('\n'))
  const rows = JSON.parse(result.stdout.join('\n'))
  assert.deepEqual(rows.map((row) => row.name), [
    'service-manager',
    'services',
    'service-sockets',
    'caps-devices',
    'cgroups',
    'unit-drift',
  ])
  assert.ok(rows.every((row) => row.ok))
})
