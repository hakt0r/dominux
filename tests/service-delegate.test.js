import { assert, test } from 'test:runner'
import { BY_NAME } from '../tools/service/catalog/index.js'
import { decide_manager, managed_by_of, unit_name } from '../tools/service/delegate.js'

const user_systemd = (extra = {}) => ({
  systemd_reachable: true,
  systemd_units: new Set([unit_name('dbus')]),
  systemd_enabled: new Set([unit_name('dbus')]),
  ...extra,
})

const system_systemd = (extra = {}) => ({
  systemd_reachable_by_scope: { user: false, system: true },
  systemd_units: new Set([unit_name('bluetooth')]),
  systemd_enabled: new Set([unit_name('bluetooth')]),
  ...extra,
})

const decide = (name, context = {}) => decide_manager(BY_NAME[name], context)

await test('inproc, inherit and live foreign contracts resolve without a manager unit', () => {
  assert.deepEqual(decide('wayland').manager, 'in-server')
  assert.equal(decide('wayland').reason, 'inproc')
  const inherited = decide('dbus', { mode: 'inherit' })
  assert.equal(inherited.manager, 'host')
  assert.equal(inherited.reason, 'inherit')
  for (
    const context of [{ live_socket: true }, { live_name: true }, { foreign: true }, { live: true }, { host: 'live' }]
  ) {
    const result = decide('dbus', { ...context, managed_by: 'session', ...user_systemd() })
    assert.equal(result.manager, 'host')
    assert.equal(result.reason, 'foreign')
    assert.equal(result.observe, true)
  }
})

await test('DOMINUX_MANAGED_BY normalizes to session, systemd or auto', () => {
  assert.equal(managed_by_of({}), 'auto')
  assert.equal(managed_by_of({ managed_by: 'systemd' }), 'systemd')
  assert.equal(managed_by_of({ managed_by: 'session' }), 'session')
  assert.equal(managed_by_of({ managed_by: 'nonsense' }), 'auto')
  assert.equal(managed_by_of({ env: { DOMINUX_MANAGED_BY: 'systemd' } }), 'systemd')
  assert.equal(managed_by_of({ builtin: true, managed_by: 'systemd' }), 'session')
})

await test('explicit session and systemd markers follow the decision table', () => {
  const forced_session = decide('dbus', { managed_by: 'session', ...user_systemd() })
  assert.equal(forced_session.manager, 'session')
  assert.equal(forced_session.reason, 'managed-by-session')
  const forced_systemd = decide('dbus', { managed_by: 'systemd', systemd_units: new Set([unit_name('dbus')]) })
  assert.equal(forced_systemd.manager, 'systemd')
  assert.equal(forced_systemd.reason, 'managed-by-systemd')
  const missing = decide('dbus', { managed_by: 'systemd', systemd_units: new Set() })
  assert.equal(missing.manager, 'session')
  assert.equal(missing.reason, 'unit-missing')
})

await test('auto mode delegates only to a reachable manager with a loaded enabled unit', () => {
  const delegated = decide('dbus', user_systemd())
  assert.equal(delegated.manager, 'systemd')
  assert.equal(delegated.reason, 'systemd')
  const disabled = decide('dbus', user_systemd({ systemd_enabled: new Set() }))
  assert.equal(disabled.manager, 'session')
  assert.equal(disabled.reason, 'unit-not-enabled')
  const missing = decide('dbus', user_systemd({ systemd_units: new Set(), systemd_enabled: new Set() }))
  assert.equal(missing.manager, 'session')
  assert.equal(missing.reason, 'unit-missing')
  const unreachable = decide('dbus', user_systemd({ systemd_reachable: false }))
  assert.equal(unreachable.manager, 'session')
  assert.equal(unreachable.reason, 'no-systemd')
  const nested_context = decide('audio', { systemd: { user: { reachable: true, loaded: true, enabled: true } } })
  assert.equal(nested_context.manager, 'systemd')
})

await test('system scope with systemd delegates and otherwise follows root/non-root rules', () => {
  const delegated = decide('bluetooth', { uid: 1000, ...system_systemd() })
  assert.equal(delegated.manager, 'systemd')
  const no_systemd_root = decide('bluetooth', { uid: 0, systemd_reachable: false })
  assert.equal(no_systemd_root.manager, 'session')
  assert.equal(no_systemd_root.reason, 'system-builtin-root')
  const no_systemd_user = decide('bluetooth', { uid: 1000, systemd_reachable: false })
  assert.equal(no_systemd_user.manager, null)
  assert.equal(no_systemd_user.disabled, true)
  assert.equal(no_systemd_user.reason, 'needs-system-manager')
  assert.ok(no_systemd_user.hint.includes('subsystem install --scope=system'))
  const unit_missing_user = decide('bluetooth', {
    uid: 1000,
    systemd_reachable_by_scope: { system: true },
    systemd_units: new Set(),
  })
  assert.equal(unit_missing_user.manager, null)
  assert.equal(unit_missing_user.reason, 'needs-system-manager')
  const explicit_missing_root = decide('bluetooth', { uid: 0, managed_by: 'systemd', systemd_units: new Set() })
  assert.equal(explicit_missing_root.manager, 'session')
  assert.equal(explicit_missing_root.reason, 'system-builtin-root')
})

await test('disabled context and invalid definitions are values, not throws', () => {
  const off = decide('dbus', { mode: 'disabled' })
  assert.equal(off.manager, null)
  assert.equal(off.disabled, true)
  const bad = decide_manager({ name: 'Bad_Name', scope: 'session' }, {})
  assert.equal(bad.disabled, true)
  assert.equal(bad.reason, 'invalid-definition')
})
