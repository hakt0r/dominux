import { assert, test } from 'test:runner'
import { BY_NAME } from '../tools/service/catalog/index.js'
import { MODES, resolve_service } from '../tools/service/resolve.js'
import { normalize } from '../src/service/definition.js'

await test('secrets runs gnome-keyring-daemon in the foreground in the catalog and external resolution', () => {
  const definition = normalize(BY_NAME.secrets).definition
  assert.equal(definition.exec.binary, 'gnome-keyring-daemon')
  assert.ok(definition.exec.args.includes('--foreground'))
  assert.ok(!definition.exec.args.includes('--daemonize'))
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
})
