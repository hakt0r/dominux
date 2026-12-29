// account — a fake logind over a plain bus. Every session read and action is
// asserted at the D-Bus boundary; no loginctl, no real system bus.

import { assert, test } from 'test:runner'
import { create_account } from '../src/tray/account/index.js'

const LOGIND_PATH = '/org/freedesktop/login1'
const MANAGER = 'org.freedesktop.login1.Manager'
const SESSION_PATH = '/org/freedesktop/login1/session/_33'
const USER_PATH = '/org/freedesktop/login1/user/_1000'
const LOCK_XML = '<interface name="org.freedesktop.login1.Manager"><method name="LockSession"/></interface>'
const ICON = '󰀄'

const manager_props = () =>
  new Map([
    ['HandleLidSwitch', 'suspend'],
    ['HandleLidSwitchExternalPower', 'suspend'],
    ['HandlePowerKey', 'poweroff'],
  ])

const session_props = (overrides = {}) =>
  new Map([
    ['Id', '3'],
    ['Name', 'alice'],
    ['User', [1000, USER_PATH]],
    ['Seat', ['seat0', '/org/freedesktop/login1/seat/seat0']],
    ['TTY', 'tty1'],
    ['Display', ''],
    ['Type', 'tty'],
    ['Class', 'user'],
    ['Active', true],
    ['LockedHint', false],
    ...Object.entries(overrides),
  ])

const DEFAULTS = Object.freeze({
  CanSuspend: () => ['yes'],
  CanHibernate: () => ['no'],
  CanPowerOff: () => ['yes'],
  CanReboot: () => ['yes'],
  ListInhibitors: () => [[]],
  GetSessionByPID: () => [SESSION_PATH],
  LockSession: () => [],
  TerminateSession: () => [],
  Suspend: () => [],
  Reboot: () => [],
  PowerOff: () => [],
})

const create_bus = (options = {}) => {
  const calls = options.calls ?? []
  const session = options.session ?? session_props()
  const introspection = options.introspection ?? LOCK_XML
  const replies = options.replies ?? new Map()
  const handlers = []
  return {
    calls,
    connected: options.connected ?? true,
    handlers,
    async call(request) {
      calls.push(request)
      if (request.member === 'Introspect') return [introspection]
      const reply = replies.get(request.member)
      if (reply !== undefined) return reply
      return DEFAULTS[request.member]?.() ?? new Error(`unexpected ${request.member}`)
    },
    async get_all_properties(request) {
      calls.push({ ...request, member: 'GetAll' })
      if (request.path === LOGIND_PATH) return options.manager_error ? new Error('logind gone') : manager_props()
      if (request.path === SESSION_PATH) return session
      return new Error(`missing ${request.path}`)
    },
    on(rule, handler) {
      const entry = { rule, handler }
      handlers.push(entry)
      return () => {}
    },
  }
}

const provider_of = async (options = {}) => {
  const bus = 'bus' in options ? options.bus : create_bus(options)
  const provider = create_account({
    bus,
    interval: 30_000,
    pid: 4242,
    read_user: () => 'alice',
    read_host: async () => 'blade',
    read_pid: async () => 4242,
    connect: options.connect,
  })
  await provider.refresh(1)
  return { bus, provider }
}

const flat = (model) => model.sections.flatMap((entry) => entry.items)
const item_of = (model, label) => flat(model).find((entry) => entry.label === label) ?? null
const row_of = (model, action) => flat(model).find((entry) => entry.action === action) ?? null
const calls_to = (bus, member) => bus.calls.filter((call) => call.member === member)

test('the account element is the user glyph with a session title and no level', async () => {
  const { provider } = await provider_of()
  const element = provider.element()
  assert.equal(element.text, ICON)
  assert.equal(element.tone, 'text')
  assert.equal(element.title, 'alice@blade · tty1')
  assert.equal(element.level, null)
  assert.equal(element.badge, 0)
})

test('the menu groups session and power actions in two compact sections', async () => {
  const { provider } = await provider_of()
  const model = provider.menu()
  assert.equal(model.title, 'alice')
  assert.equal(model.subtitle, 'blade')
  assert.deepEqual(model.sections.map((entry) => entry.title), ['Session', 'Power'])
  assert.deepEqual(flat(model).map((entry) => entry.label), ['Lock', 'Log out', 'Suspend…', 'Reboot…', 'Power off…'])
  assert.deepEqual(
    flat(model).map((entry) => entry.action),
    ['account:lock', 'account:logout', 'account:suspend', 'account:reboot', 'account:poweroff'],
  )
  assert.equal(item_of(model, 'Lock').icon, '󰌾')
  assert.equal(item_of(model, 'Log out').disabled, false)
})

test('unavailable power rows stay disabled with the raw Can answer', async () => {
  const { bus, provider } = await provider_of({ replies: new Map([['CanReboot', ['no']]]) })
  const row = item_of(provider.menu(), 'Reboot…')
  assert.deepEqual([row.disabled, row.detail], [true, 'unavailable (no)'])
  const outcome = await provider.act('account:reboot')
  assert.ok(outcome instanceof Error)
  assert.equal(outcome.message, 'reboot is unavailable (no)')
  assert.equal(calls_to(bus, 'Reboot').length, 0)
  assert.equal(item_of(provider.menu(), 'Reboot now?'), null)
})

test('power actions confirm on a three-row screen before logind', async () => {
  for (
    const [action, verb, member] of [
      ['suspend', 'Suspend', 'Suspend'],
      ['reboot', 'Reboot', 'Reboot'],
      ['poweroff', 'Power off', 'PowerOff'],
    ]
  ) {
    const { bus, provider } = await provider_of()
    assert.equal(await provider.act(`account:${action}`), null)
    assert.equal(calls_to(bus, member).length, 0)
    const confirm = provider.menu()
    assert.deepEqual(flat(confirm).map((entry) => entry.label), [`${verb} now?`, verb, 'Cancel'])
    assert.equal(item_of(confirm, `${verb} now?`).tone, 'warn')
    assert.equal(await provider.act(`account:confirm:${action}`), null)
    const call = calls_to(bus, member)[0]
    assert.deepEqual([call.interface, call.signature, call.body], [MANAGER, 'b', [false]])
  }
})

test('cancelling returns to the action menu without calling logind', async () => {
  const { bus, provider } = await provider_of()
  await provider.act('account:reboot')
  assert.equal(flat(provider.menu()).length, 3)
  await provider.act('nav:back')
  assert.equal(calls_to(bus, 'Reboot').length, 0)
  assert.equal(flat(provider.menu()).length, 5)
})

test('logout terminates this session', async () => {
  const { bus, provider } = await provider_of()
  assert.equal(await provider.act('account:logout'), null)
  const call = calls_to(bus, 'TerminateSession')[0]
  assert.deepEqual([call.interface, call.signature, call.body], [MANAGER, 's', ['3']])
  assert.equal(item_of(provider.menu(), 'Log out').disabled, true)
  assert.equal(item_of(provider.menu(), 'Log out').detail, 'no session')
  assert.equal(provider.element().title, 'alice@blade · no session')
})

test('lock only appears when logind advertises LockSession', async () => {
  const with_lock = await provider_of()
  assert.ok(item_of(with_lock.provider.menu(), 'Lock'))
  assert.equal(await with_lock.provider.act('account:lock'), null)
  const call = calls_to(with_lock.bus, 'LockSession')[0]
  assert.deepEqual([call.interface, call.signature, call.body], [MANAGER, 's', ['3']])

  const introspection = '<interface name="org.freedesktop.login1.Manager"/>'
  const without = await provider_of({ introspection })
  assert.equal(item_of(without.provider.menu(), 'Lock'), null)
  const outcome = await without.provider.act('account:lock')
  assert.ok(outcome instanceof Error)
  assert.equal(outcome.message, 'no session locker available')
  assert.equal(calls_to(without.bus, 'LockSession').length, 0)
})

test('act returns errors as values and the menu shows the failure', async () => {
  const { provider } = await provider_of()
  const unknown = await provider.act('account:bogus')
  assert.ok(unknown instanceof Error)
  assert.equal(unknown.message, 'unknown power action: bogus')
  assert.equal(item_of(provider.menu(), 'unknown power action: bogus').tone, 'bad')

  const other = await provider.act('nonsense')
  assert.ok(other instanceof Error)
  assert.equal(other.message, 'unknown action: nonsense')

  const failing = await provider_of({
    replies: new Map([['PowerOff', new Error('org.freedesktop.DBus.Error.AccessDenied: denied')]]),
  })
  await failing.provider.act('account:poweroff')
  const denied = await failing.provider.act('account:confirm:poweroff')
  assert.ok(denied instanceof Error)
  assert.equal(item_of(failing.provider.menu(), 'org.freedesktop.DBus.Error.AccessDenied: denied').tone, 'bad')
})

test('an unavailable logind keeps the identity and one explanation', async () => {
  const bus = create_bus({
    manager_error: true,
    replies: new Map([['GetSessionByPID', new Error('service unknown')]]),
  })
  const { provider } = await provider_of({ bus })
  const element = provider.element()
  assert.equal(element.text, ICON)
  assert.equal(element.tone, 'text')
  assert.equal(element.title, 'alice@blade · no session')
  const model = provider.menu()
  assert.equal(model.sections.length, 1)
  assert.deepEqual(
    model.sections[0].items.map((entry) => [entry.label, entry.tone]),
    [['logind unavailable', 'bad']],
  )
})

test('a lost bus reconnects on the next refresh', async () => {
  const first = create_bus()
  let connections = 0
  const provider = create_account({
    bus: first,
    interval: 30_000,
    pid: 4242,
    read_user: () => 'alice',
    read_host: async () => 'blade',
    read_pid: async () => 4242,
    connect: async () => {
      connections += 1
      return create_bus()
    },
  })
  await provider.refresh(1)
  assert.equal(provider.element().title, 'alice@blade · tty1')
  first.connected = false
  await provider.refresh(40_000)
  assert.equal(connections, 1)
  assert.equal(provider.element().title, 'alice@blade · tty1')
})
