import { assert, test } from 'test:runner'
import { BY_NAME } from '../tools/service/catalog/index.js'
import { MODES, resolve_service } from '../tools/service/resolve.js'
import { normalize } from '../src/service/definition.js'
import { create_activator } from '../src/dbusd/activator.js'
import { entry_for, registry_of } from './dbusd-services-helpers.js'

await test('secrets runs gnome-keyring-daemon in the foreground in the catalog and external resolution', () => {
  const definition = normalize(BY_NAME.secrets).definition
  assert.equal(definition.exec.binary, 'gnome-keyring-daemon')
  assert.equal(definition.ready, 'dbus-name')
  assert.equal(definition.readyName, 'org.freedesktop.secrets')
  assert.equal(definition.readyBus, 'session')
  assert.ok(definition.exec.args.includes('--foreground'))
  assert.ok(!definition.exec.args.includes('--daemonize'))
  assert.ok(!definition.exec.args.includes('--unlock'))
  assert.equal(definition.restart, 'always')
  const resolved = resolve_service(BY_NAME.secrets, {
    profile: 'dominux',
    services: { secrets: 'system' },
    binaries: new Set(['gnome-keyring-daemon']),
    paths: new Set(),
    bundle: {},
    sockets: new Set(),
    live_sockets: new Set(),
    env: {},
    runtime: '/run/session',
  })
  assert.equal(resolved.mode, MODES.SYSTEM)
  assert.ok(resolved.exec.args.includes('--foreground'))
  assert.ok(!resolved.exec.args.includes('--daemonize'))
  assert.ok(!resolved.exec.args.includes('--unlock'))
})

await test('org.freedesktop.secrets activation starts the managed unit instead of a second daemon', async () => {
  const started = []
  const activator = create_activator({
    runtime: '/run/dominus/s1',
    socket_path: '/run/dominus/s1/bus',
    registry: registry_of([entry_for({
      name: 'org.freedesktop.secrets',
      argv: ['/usr/bin/gnome-keyring-daemon', '--start', '--foreground', '--components=secrets'],
    })]),
    backend: 'auto',
    connect_control: async () => ({
      start: async (unit) => {
        started.push(unit)
        return { ok: true }
      },
      close: async () => {},
    }),
    wait_for_name: async () => true,
    has_owner: () => false,
    allow_exec: true,
    spawn: async () => {
      throw new Error('activation must not spawn another gnome-keyring-daemon')
    },
  })
  const result = await activator.start('org.freedesktop.secrets')
  assert.equal(result.ok, true, result?.message)
  assert.deepEqual(started, ['secrets'])
})
