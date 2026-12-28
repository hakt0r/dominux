import { assert, test } from 'test:runner'
import { BY_NAME } from '../tools/service/catalog/index.js'
import { subsystem_unit_files } from '../tools/service/install.js'
import {
  caps_devices_check,
  cgroups_check,
  service_checks,
  service_manager_check,
  service_sockets_check,
  services_check,
  unit_drift_check,
} from '../tools/cli/doctor.js'

await test('service-manager reports systemd state or the builtin fallback', async () => {
  const systemd = await service_manager_check({
    manager: { user: { reachable: true, state: 'running' }, system: { reachable: false, state: 'unavailable' } },
  })
  assert.equal(systemd.name, 'service-manager')
  assert.equal(systemd.ok, true)
  assert.ok(systemd.detail.includes('systemd user:running'))
  const builtin = await service_manager_check({ manager: { reachable: false, state: 'unavailable' } })
  assert.equal(builtin.ok, true)
  assert.ok(builtin.detail.includes('builtin supervisor'))
  const calls = []
  const probed = await service_manager_check({
    uid: 0,
    run: async (argv) => {
      calls.push(argv)
      return { success: true, stdout: 'running\n', stderr: '' }
    },
  })
  assert.equal(probed.ok, true)
  assert.ok(probed.detail.includes('systemd user:running system:running'))
  assert.deepEqual(calls.map((argv) => argv.slice(0, 2)), [['systemctl', '--user'], ['systemctl', 'is-system-running']])
})

await test('services summarises active, failed and inactive records', async () => {
  const healthy = await services_check({ services: { dbus: { active: 'active' }, audio: { active: 'inactive' } } })
  assert.equal(healthy.name, 'services')
  assert.equal(healthy.ok, true)
  assert.ok(healthy.detail.includes('1 active'))
  assert.ok(healthy.detail.includes('1 inactive'))
  const failing = await services_check({ services: { dbus: { active: 'active' }, audio: { active: 'failed' } } })
  assert.equal(failing.ok, false)
  assert.ok(failing.detail.includes('1 failed'))
  assert.ok(failing.hint.includes('subsystem status'))
})

await test('service-sockets flags conflicts but accepts live and absent sockets', async () => {
  const ok = await service_sockets_check({
    sockets: [{ name: 'bus', path: '/run/bus', state: 'live' }, { name: 'ctl', path: '/run/ctl', state: 'absent' }],
  })
  assert.equal(ok.name, 'service-sockets')
  assert.equal(ok.ok, true)
  assert.ok(ok.detail.includes('bus:live'))
  const conflict = await service_sockets_check({ sockets: [{ name: 'bus', path: '/run/bus', state: 'conflict' }] })
  assert.equal(conflict.ok, false)
  assert.ok(conflict.detail.includes('bus:conflict'))
  const probed = await service_sockets_check({
    sockets: ['/run/sock'],
    socket_probe: (path) => path === '/run/sock' ? 'live' : 'absent',
  })
  assert.equal(probed.ok, true)
  assert.ok(probed.detail.includes('/run/sock:live'))
})

await test('caps-devices reports identity, capabilities, device states and groups', async () => {
  const row = await caps_devices_check({
    identity: { uid: 1000 },
    caps: ['CAP_NET_RAW'],
    groups: ['audio', 'video'],
    devices: ['/dev/snd', '/dev/uhid'],
    device_states: { '/dev/snd': 'ok', '/dev/uhid': 'missing' },
  })
  assert.equal(row.name, 'caps-devices')
  assert.equal(row.ok, true)
  assert.ok(row.detail.includes('uid=1000'))
  assert.ok(row.detail.includes('caps=CAP_NET_RAW'))
  assert.ok(row.detail.includes('/dev/snd:ok'))
  assert.ok(row.detail.includes('groups=audio,video'))
  const denied = await caps_devices_check({
    identity: { uid: 1000 },
    caps: [],
    groups: ['video'],
    devices: ['/dev/snd'],
    readable: (path) => path === '/dev/snd' ? 'denied' : 'missing',
  })
  assert.equal(denied.ok, false)
  assert.ok(denied.hint.includes('audio group'))
})

await test('cgroups reports delegated, root, read-only and unavailable modes', async () => {
  const delegated = await cgroups_check({ cgroup: { available: true, mode: 'delegated', base: '/sys/fs/cgroup/x' } })
  assert.equal(delegated.name, 'cgroups')
  assert.equal(delegated.ok, true)
  assert.ok(delegated.detail.includes('delegated'))
  const root = await cgroups_check({ cgroup: { available: true, mode: 'root', root: '/sys/fs/cgroup' } })
  assert.ok(root.detail.includes('root'))
  const ro = await cgroups_check({ cgroup: { available: true, mode: 'read-only', base: '/sys/fs/cgroup/x' } })
  assert.ok(ro.detail.includes('read-only'))
  const none = await cgroups_check({ cgroup: { available: false, mode: 'none' } })
  assert.equal(none.ok, true)
  assert.ok(none.detail.includes('unavailable'))
})

await test('unit-drift compares installed unit text with the renderer', async () => {
  const definitions = [BY_NAME.dbus]
  const expected = subsystem_unit_files(definitions, { scope: 'user' })
  const clean = await unit_drift_check({ definitions, scope: 'user', files: expected.files })
  assert.equal(clean.name, 'unit-drift')
  assert.equal(clean.ok, true)
  assert.ok(clean.detail.includes('units match'))
  const drifted = await unit_drift_check({
    definitions,
    scope: 'user',
    files: { ...expected.files, 'dominux-dbus.service': 'stale\n' },
  })
  assert.equal(drifted.ok, false)
  assert.ok(drifted.detail.includes('drifted: dominux-dbus.service'))
  const missing = await unit_drift_check({
    definitions,
    scope: 'user',
    files: { 'dominux-dbus.service': expected.files['dominux-dbus.service'] },
  })
  assert.equal(missing.ok, false)
  assert.ok(missing.detail.includes('missing: dominux-dbus.socket'))
  const none = await unit_drift_check({ definitions, scope: 'user', files: {} })
  assert.equal(none.ok, true)
  assert.ok(none.detail.includes('no units installed'))
})

await test('service_checks returns the complete doctor service row set', async () => {
  const rows = await service_checks({
    manager: { reachable: false, state: 'unavailable' },
    services: { dbus: { active: 'active' } },
    sockets: [],
    identity: { uid: 1000 },
    caps: [],
    groups: [],
    devices: [],
    cgroup: { available: false, mode: 'none' },
    definitions: [BY_NAME.dbus],
    files: {},
  })
  assert.deepEqual(rows.map((row) => row.name), [
    'service-manager',
    'services',
    'service-sockets',
    'caps-devices',
    'cgroups',
    'unit-drift',
  ])
})
