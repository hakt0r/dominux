import { assert, test } from 'test:runner'
import { list_rows, plan_entries, run, status_entries } from '../tools/cli/subsystem.js'
import { base_deps, capture, CONTEXT } from './subsystem-cli-helpers.js'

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
  const control = {
    status: async () => ({ name: 'dbus', active: 'active', sub: 'control', pid: 1, manager: 'session' }),
  }
  const systemd = {
    status: async () => ({ name: 'dbus', active: 'active', sub: 'systemd', pid: 2, manager: 'systemd' }),
  }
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
    {
      name: 'a',
      description: 'a',
      scope: 'session',
      kind: 'daemon',
      exec: { builtin: 'dbus' },
      enabledBy: ['dominux'],
      after: ['b'],
      ready: 'immediate',
    },
    {
      name: 'b',
      description: 'b',
      scope: 'session',
      kind: 'daemon',
      exec: { builtin: 'audio' },
      enabledBy: ['dominux'],
      after: ['a'],
      ready: 'immediate',
    },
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
  const dbus = {
    get_unit: async (
      name,
    ) => (name === 'dbus' ? from_dbus : Object.assign(new Error('unknown'), { code: 'unknown-unit' })),
  }
  const control = {
    status: async () => ({ name: 'dbus', active: 'active', sub: 'control', pid: 1, manager: 'session' }),
  }
  const systemd = {
    status: async () => ({ name: 'dbus', active: 'active', sub: 'systemd', pid: 2, manager: 'systemd' }),
  }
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
    get_unit: async (name) => ({
      name,
      active: 'active',
      sub: name === 'mesh' ? 'mesh' : 'dbus',
      pid: 10,
      manager: 'session',
    }),
  }
  const result = await status_entries([], base_deps({ dbus }))
  const names = result.records.map((record) => record.name)
  assert.ok(names.includes('mesh'))
  assert.equal(result.records.find((record) => record.name === 'mesh').sub, 'mesh')
})
