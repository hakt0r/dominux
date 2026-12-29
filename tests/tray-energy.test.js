// tray energy — a fake UPower, logind and PowerProfiles bus. No daemon, no
// sysfs, no commands: every read and action is asserted at the D-Bus boundary.

import { assert, test } from 'test:runner'
import { create_energy } from '../src/tray/energy/index.js'

const UPOWER = 'org.freedesktop.UPower'
const UPOWER_PATH = '/org/freedesktop/UPower'
const DEVICE_IFACE = 'org.freedesktop.UPower.Device'
const DEVICES = '/org/freedesktop/UPower/devices'
const BATTERY = `${DEVICES}/battery_BAT0`
const LINE = `${DEVICES}/line_power_AC`
const DISPLAY = `${DEVICES}/DisplayDevice`
const LOGIND = 'org.freedesktop.login1'
const LOGIND_PATH = '/org/freedesktop/login1'
const LOGIND_IFACE = 'org.freedesktop.login1.Manager'
const PROFILES = 'net.hadess.PowerProfiles'
const PROFILES_PATH = '/net/hadess/PowerProfiles'
const PROPERTIES = 'org.freedesktop.DBus.Properties'

const in_namespace = (path, namespace) => {
  const base = namespace.endsWith('/') ? namespace.slice(0, -1) : namespace
  return path === base || path.startsWith(`${base}/`)
}

const matches = (rule, message) => {
  if ((rule.type ?? 'signal') !== message.type) return false
  if (rule.interface !== undefined && rule.interface !== message.interface) return false
  if (rule.member !== undefined && rule.member !== message.member) return false
  if (rule.path !== undefined && rule.path !== message.path) return false
  if (rule.path_namespace !== undefined && !in_namespace(message.path, rule.path_namespace)) return false
  return true
}

const create_bus = ({ properties = new Map(), replies = new Map() } = {}) => {
  const calls = []
  const set_calls = []
  const handlers = []
  const bus = {
    calls,
    set_calls,
    handlers,
    async call(request) {
      calls.push(request)
      const reply = replies.get(`${request.interface}.${request.member}`)
      return reply === undefined ? new Error(`fake: no reply for ${request.member}`) : reply(request)
    },
    async get_all_properties(request) {
      calls.push({ ...request, member: 'GetAll' })
      const value = properties.get(`${request.interface}|${request.path}`)
      return value === undefined ? new Error(`fake: no properties for ${request.path}`) : value
    },
    async set_property(request) {
      set_calls.push(request)
      const entry = properties.get(`${request.interface}|${request.path}`)
      if (entry instanceof Map) entry.set(request.name, request.value)
      return undefined
    },
    on(rule, handler) {
      const entry = { rule, handler }
      handlers.push(entry)
      return () => {
        const at = handlers.indexOf(entry)
        if (at >= 0) handlers.splice(at, 1)
      }
    },
    async deliver(message) {
      const full = { type: 'signal', ...message }
      for (const entry of [...handlers]) if (matches(entry.rule, full)) await entry.handler(full)
    },
  }
  return bus
}

const device_props = (overrides = {}) =>
  new Map(
    Object.entries({
      Type: 2,
      State: 2,
      Percentage: 87,
      Energy: 45,
      EnergyFull: 52,
      EnergyFullDesign: 60,
      EnergyRate: -12,
      Voltage: 12,
      TimeToEmpty: 13_500,
      TimeToFull: 0,
      Capacity: 86.6667,
      CycleCount: 100,
      HealthPercentage: 87,
      WarningLevel: 1,
      IsPresent: true,
      IsRechargeable: true,
      IconName: 'battery-good',
      Model: 'Fake battery',
      NativePath: '/sys/class/power_supply/BAT0',
      ChargeControlEndThreshold: 80,
      ...overrides,
    }),
  )

const defaults = () => {
  const properties = new Map([
    [`${UPOWER}|${UPOWER_PATH}`, new Map([['OnBattery', true]])],
    [`${DEVICE_IFACE}|${BATTERY}`, device_props()],
    [`${DEVICE_IFACE}|${LINE}`, new Map([['Type', 1], ['IsPresent', true], ['Online', true]])],
    [`${DEVICE_IFACE}|${DISPLAY}`, device_props()],
    [
      `${LOGIND_IFACE}|${LOGIND_PATH}`,
      new Map([
        ['HandleLidSwitch', 'suspend'],
        ['HandleLidSwitchExternalPower', 'suspend'],
        ['HandlePowerKey', 'poweroff'],
      ]),
    ],
    [
      `${PROFILES}|${PROFILES_PATH}`,
      new Map([
        ['Profiles', [{ Profile: 'power-saver' }, { Profile: 'balanced' }, { Profile: 'performance' }]],
        ['ActiveProfile', 'balanced'],
      ]),
    ],
  ])
  const replies = new Map([
    [`${UPOWER}.EnumerateDevices`, () => [[BATTERY, LINE, DISPLAY]]],
    [`${UPOWER}.GetDisplayDevice`, () => [DISPLAY]],
    [`${LOGIND_IFACE}.CanSuspend`, () => ['yes']],
    [`${LOGIND_IFACE}.CanHibernate`, () => ['no']],
    [`${LOGIND_IFACE}.CanPowerOff`, () => ['yes']],
    [`${LOGIND_IFACE}.CanReboot`, () => ['yes']],
    [`${LOGIND_IFACE}.ListInhibitors`, () => [[['sleep', 'dominux', 'tray', 'block', 1000, 4242]]]],
    [`${LOGIND_IFACE}.Inhibit`, () => [42]],
    [`${LOGIND_IFACE}.Suspend`, () => []],
    [`${LOGIND_IFACE}.Hibernate`, () => []],
    [`${LOGIND_IFACE}.Reboot`, () => []],
    [`${LOGIND_IFACE}.PowerOff`, () => []],
  ])
  return { properties, replies }
}

const fixture = async (options = {}) => {
  const base = defaults()
  const properties = options.properties ?? base.properties
  const replies = options.replies ?? base.replies
  const bus = create_bus({ properties, replies })
  const closed = []
  const provider = create_energy({
    bus,
    interval: 30_000,
    read_profile_sysfs: options.read_profile_sysfs ?? (async () => null),
    write_profile_sysfs: options.write_profile_sysfs,
    read_governor_sysfs: options.read_governor_sysfs,
    write_governor_sysfs: options.write_governor_sysfs,
    read_threshold: options.read_threshold ?? (async () => null),
    close_fd: (fd) => closed.push(fd),
    connect: options.connect,
  })
  await provider.refresh(1)
  return { bus, provider, closed, properties }
}

const all_items = (model) => model.sections.flatMap((entry) => entry.items)
const row_of = (model, action) => all_items(model).find((entry) => entry.action === action) ?? null
const item_of = (model, label) => all_items(model).find((entry) => entry.label === label) ?? null
const calls_to = (bus, member) => bus.calls.filter((call) => call.member === member)

test('the idle bar element carries the glyph and level, not the percentage', async () => {
  const { provider } = await fixture()
  assert.equal(provider.id, 'energy')
  assert.equal(provider.title, 'Energy')
  assert.equal(provider.interval, 30_000)
  assert.deepEqual(provider.element(), {
    text: '󰁹',
    tone: 'good',
    title: '87% · discharging · 3h 45m left',
    level: 0.87,
    levels: null,
    badge: 0,
    pulse: false,
  })
})

test('the energy expansions toggle through the provider', async () => {
  const { provider } = await fixture()
  const collapsed = all_items(provider.menu()).length
  await provider.act('energy:power')
  assert.equal(row_of(provider.menu(), 'power:suspend') !== null, true)
  await provider.act('energy:details')
  assert.equal(row_of(provider.menu(), 'power:suspend'), null)
  assert.equal(item_of(provider.menu(), 'Voltage').trailing, '12.00 V')
  await provider.act('nav:back')
  assert.equal(all_items(provider.menu()).length, collapsed)
})

test('the provider reads exact UPower and logind members', async () => {
  const { bus } = await fixture()
  const members = bus.calls.map((call) => call.member)
  assert.ok(members.includes('EnumerateDevices'))
  assert.ok(members.includes('GetDisplayDevice'))
  assert.ok(members.includes('CanSuspend'))
  assert.ok(members.includes('CanHibernate'))
  assert.ok(members.includes('CanPowerOff'))
  assert.ok(members.includes('CanReboot'))
  assert.ok(members.includes('ListInhibitors'))
  const enumerate = calls_to(bus, 'EnumerateDevices')[0]
  assert.deepEqual([enumerate.destination, enumerate.path, enumerate.interface], [UPOWER, UPOWER_PATH, UPOWER])
  const display = calls_to(bus, 'GetDisplayDevice')[0]
  assert.deepEqual([display.destination, display.path, display.interface], [UPOWER, UPOWER_PATH, UPOWER])
  const can = calls_to(bus, 'CanSuspend')[0]
  assert.deepEqual([can.destination, can.path, can.interface], [LOGIND, LOGIND_PATH, LOGIND_IFACE])
  const device_read = bus.calls.find((call) => call.member === 'GetAll' && call.interface === DEVICE_IFACE)
  assert.equal(device_read.destination, UPOWER)
})

test('the provider subscribes to UPower devices, logind sleep and profiles', async () => {
  const { bus } = await fixture()
  const rules = bus.handlers.map((entry) => entry.rule)
  assert.ok(
    rules.some(
      (rule) =>
        rule.path_namespace === DEVICES &&
        rule.interface === PROPERTIES &&
        rule.member === 'PropertiesChanged',
    ),
  )
  assert.ok(
    rules.some(
      (rule) => rule.path === LOGIND_PATH && rule.interface === LOGIND_IFACE && rule.member === 'PrepareForSleep',
    ),
  )
  assert.ok(
    rules.some(
      (rule) => rule.path === PROFILES_PATH && rule.interface === PROPERTIES && rule.member === 'PropertiesChanged',
    ),
  )
})

test('a PropertiesChanged signal refreshes the battery without polling', async () => {
  const { bus, provider, properties } = await fixture()
  properties.set(`${DEVICE_IFACE}|${DISPLAY}`, device_props({ Percentage: 41, State: 2, TimeToEmpty: 3_600 }))
  properties.set(`${DEVICE_IFACE}|${BATTERY}`, device_props({ Percentage: 41, State: 2, TimeToEmpty: 3_600 }))
  await bus.deliver({
    path: DISPLAY,
    interface: PROPERTIES,
    member: 'PropertiesChanged',
    body: ['org.freedesktop.UPower.Device', new Map([['Percentage', 41]]), []],
  })
  assert.equal(provider.element().text, '󰁹')
  assert.equal(provider.element().level, 0.41)
  assert.equal(provider.element().title, '41% · discharging · 1h left')
})

test('profile radios set ActiveProfile on the daemon', async () => {
  const { bus, provider } = await fixture()
  await provider.act('profile:performance')
  assert.deepEqual(bus.set_calls, [
    {
      destination: PROFILES,
      path: PROFILES_PATH,
      interface: PROFILES,
      name: 'ActiveProfile',
      signature: 's',
      value: 'performance',
    },
  ])
  assert.equal(row_of(provider.menu(), 'profile:performance').checked, true)
  assert.equal(provider.element().text, '󰁹')
  assert.equal(provider.element().level, 0.87)
})

test('an unknown profile becomes a failure row and changes nothing', async () => {
  const { bus, provider } = await fixture()
  await provider.act('profile:turbo')
  assert.equal(bus.set_calls.length, 0)
  const failure = all_items(provider.menu()).find((entry) => entry.kind === 'label' && entry.tone === 'bad')
  assert.equal(failure.label, 'unknown profile: turbo')
})

test('suspend is called directly with the interactive flag false', async () => {
  const { bus, provider } = await fixture()
  await provider.act('power:suspend')
  const call = calls_to(bus, 'Suspend')[0]
  assert.deepEqual([call.interface, call.signature, call.body], [LOGIND_IFACE, 'b', [false]])
  assert.equal(row_of(provider.menu(), 'energy:power').label, 'Sleep & power')
})

test('power off asks inline first and only calls logind on confirmation', async () => {
  const { bus, provider } = await fixture()
  await provider.act('power:poweroff')
  assert.equal(calls_to(bus, 'PowerOff').length, 0)
  const confirm = provider.menu()
  assert.equal(all_items(confirm).length, 3, 'confirmation stays at three rows')
  assert.equal(item_of(confirm, 'Power off now?').tone, 'warn')
  assert.equal(row_of(confirm, 'power:confirm:poweroff').label, 'Power off')
  assert.equal(row_of(confirm, 'nav:back').label, 'Cancel')

  await provider.act('power:confirm:poweroff')
  const call = calls_to(bus, 'PowerOff')[0]
  assert.deepEqual([call.interface, call.signature, call.body], [LOGIND_IFACE, 'b', [false]])
  assert.equal(row_of(provider.menu(), 'energy:power').label, 'Sleep & power')
})

test('reboot confirmation can be cancelled with nav:back', async () => {
  const { bus, provider } = await fixture()
  await provider.act('power:reboot')
  assert.equal(item_of(provider.menu(), 'Reboot now?').tone, 'warn')
  await provider.act('nav:back')
  assert.equal(calls_to(bus, 'Reboot').length, 0)
  assert.equal(item_of(provider.menu(), 'Reboot now?'), null)
  await provider.act('energy:power')
  assert.equal(row_of(provider.menu(), 'power:reboot').disabled, false)
})

test('hibernate is disabled when CanHibernate says no', async () => {
  const { bus, provider } = await fixture()
  await provider.act('energy:power')
  assert.equal(row_of(provider.menu(), 'power:hibernate').disabled, true)
  await provider.act('power:hibernate')
  assert.equal(item_of(provider.menu(), 'Hibernate now?'), null)
  assert.equal(calls_to(bus, 'Hibernate').length, 0)
  const failure = all_items(provider.menu()).find((entry) => entry.kind === 'label' && entry.tone === 'bad')
  assert.equal(failure.label, 'hibernate is unavailable (no)')
})

test('the sleep inhibit toggle acquires and releases the logind descriptor', async () => {
  const { bus, provider, closed } = await fixture()
  assert.equal(row_of(provider.menu(), 'sleep:inhibit:on').checked, false)

  await provider.act('sleep:inhibit:on')
  const inhibit = calls_to(bus, 'Inhibit')[0]
  assert.deepEqual([inhibit.interface, inhibit.signature, inhibit.body], [
    LOGIND_IFACE,
    'ssss',
    ['sleep', 'dominux', 'dominux power panel', 'block'],
  ])
  assert.equal(row_of(provider.menu(), 'sleep:inhibit:off').checked, true)
  assert.equal(row_of(provider.menu(), 'sleep:inhibit:off').detail, 'dominux · dominux power panel')

  await provider.act('sleep:inhibit:off')
  assert.deepEqual(closed, [42])
  assert.equal(row_of(provider.menu(), 'sleep:inhibit:on').checked, false)
})

test('no D-Bus still renders a dim element and a read-only sysfs profile list', async () => {
  const provider = create_energy({
    bus: null,
    interval: 30_000,
    connect: async () => new Error('no socket'),
    read_profile_sysfs: async () => ({
      current: 'balanced',
      choices: ['low-power', 'balanced', 'performance'],
      writable: false,
    }),
    read_threshold: async () => null,
  })
  await provider.refresh(1)
  assert.deepEqual(provider.element(), {
    text: '󰂃',
    tone: 'dim',
    title: 'No power supply',
    level: null,
    levels: null,
    badge: 0,
    pulse: false,
  })
  const model = provider.menu()
  assert.deepEqual([item_of(model, 'Battery').detail, item_of(model, 'Battery').tone], ['UPower unavailable', 'bad'])
  assert.equal(item_of(model, 'Balanced').checked, true)
  assert.equal(item_of(model, 'Balanced').disabled, true)
  assert.equal(item_of(model, 'Balanced').detail, 'read-only (root required)')
  assert.equal(item_of(model, 'Balanced').trailing, 'active')
  await provider.act('energy:power')
  assert.equal(row_of(provider.menu(), 'power:suspend').disabled, true)
})

test('writable sysfs platform profiles switch through the injected writer', async () => {
  let current = 'balanced'
  const written = []
  const provider = create_energy({
    bus: null,
    interval: 30_000,
    connect: async () => new Error('no socket'),
    read_profile_sysfs: async () => ({
      current,
      choices: ['low-power', 'balanced', 'performance'],
      writable: true,
    }),
    write_profile_sysfs: async (profile) => {
      written.push(profile)
      current = profile
      return null
    },
    read_threshold: async () => null,
  })
  await provider.refresh(1)
  assert.equal(item_of(provider.menu(), 'Balanced').disabled, false)
  await provider.act('profile:performance')
  assert.deepEqual(written, ['performance'])
  assert.equal(item_of(provider.menu(), 'Performance').checked, true)
  assert.equal(item_of(provider.menu(), 'Performance').trailing, 'active')
  await provider.refresh(30_001)
  assert.equal(item_of(provider.menu(), 'Performance').checked, true)
})

test('a denied sysfs profile write is an honest failure row and keeps the active profile', async () => {
  const provider = create_energy({
    bus: null,
    interval: 30_000,
    connect: async () => new Error('no socket'),
    read_profile_sysfs: async () => ({
      current: 'balanced',
      choices: ['low-power', 'balanced', 'performance'],
      writable: true,
    }),
    write_profile_sysfs: async () => new Error('permission denied'),
    read_threshold: async () => null,
  })
  await provider.refresh(1)
  await provider.act('profile:performance')
  assert.equal(item_of(provider.menu(), 'Balanced').checked, true)
  const failure = all_items(provider.menu()).find((entry) => entry.kind === 'label' && entry.tone === 'bad')
  assert.equal(failure.label, 'permission denied')
})

test('cpu governors switch through the sysfs writer and report failures', async () => {
  const written = []
  let fail = null
  let current = 'powersave'
  const provider = await fixture({
    read_governor_sysfs: async () => ({
      policies: [{ policy: 'policy0', current }],
      available: ['performance', 'powersave'],
      active: current,
      writable: true,
    }),
    write_governor_sysfs: async (governor) => {
      written.push(governor)
      if (fail !== null) return fail
      current = governor
      return null
    },
  })
  assert.equal(row_of(provider.provider.menu(), 'governor:powersave').checked, true)
  await provider.provider.act('governor:performance')
  assert.deepEqual(written, ['performance'])
  assert.equal(row_of(provider.provider.menu(), 'governor:performance').checked, true)
  assert.equal(row_of(provider.provider.menu(), 'governor:performance').trailing, 'active')
  fail = new Error('permission denied')
  await provider.provider.act('governor:powersave')
  assert.equal(row_of(provider.provider.menu(), 'governor:performance').checked, true)
  const failure = all_items(provider.provider.menu()).find((entry) => entry.kind === 'label' && entry.tone === 'bad')
  assert.equal(failure.label, 'permission denied')
})
