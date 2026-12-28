import { assert, test } from 'test:runner'
import { parse_roles, resolve_roles, ROLE_NAMES } from '../src/bar/roles.js'

const config = { tray: true, sni: true, notifications: true }

test('the primary panel owns every role by default', () => {
  assert.deepEqual(resolve_roles({ primary: true, config }), {
    dock: true,
    notifications: true,
    watcher: true,
    sni: true,
  })
})

test('a non-primary panel owns no roles unless roles are pinned for tests', () => {
  assert.deepEqual(resolve_roles({ primary: false, config }), {
    dock: false,
    notifications: false,
    watcher: false,
    sni: false,
  })
  assert.deepEqual(resolve_roles({ primary: false, config, roles: 'dock,notify' }), {
    dock: true,
    notifications: true,
    watcher: false,
    sni: false,
  })
  assert.deepEqual(resolve_roles({ primary: false, config, roles: ['sni'] }), {
    dock: false,
    notifications: false,
    watcher: true,
    sni: true,
  })
  assert.deepEqual(resolve_roles({ primary: true, config, roles: '' }), {
    dock: false,
    notifications: false,
    watcher: false,
    sni: false,
  })
})

test('config flags still disable roles and unknown names are ignored', () => {
  assert.deepEqual(resolve_roles({ primary: true, config: { tray: false, sni: true, notifications: true } }), {
    dock: false,
    notifications: true,
    watcher: false,
    sni: false,
  })
  assert.deepEqual(resolve_roles({ primary: true, config: { tray: true, sni: false, notifications: false } }), {
    dock: true,
    notifications: false,
    watcher: false,
    sni: false,
  })
  assert.deepEqual(parse_roles('Dock, bogus, SNI, dock'), ['dock', 'sni'])
  assert.equal(parse_roles(null), null)
  assert.deepEqual(ROLE_NAMES, ['dock', 'notify', 'sni'])
})
