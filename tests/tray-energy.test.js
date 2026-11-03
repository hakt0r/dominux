// tray energy — a fake UPower, logind and PowerProfiles bus. No daemon, no
// sysfs, no commands: every read and action is asserted at the D-Bus boundary.

import { test, assert } from 'test:runner'
import { create_energy } from '../src/tray/energy/index.js'
import { DEVICE_STATE, state_name } from '../src/tray/energy/model.js'
import { duration_text } from '../src/tray/energy/format.js'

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
        ['Profiles', [{ profile: 'power-saver' }, { profile: 'balanced' }, { profile: 'performance' }]],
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
const section_of = (model, title) => model.sections.find((entry) => entry.title === title) ?? null
const calls_to = (bus, member) => bus.calls.filter((call) => call.member === member)

test('the State enum maps every UPower value', () => {
  assert.deepEqual(Object.keys(DEVICE_STATE), ['1', '2', '3', '4', '5', '6'])
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6, 0, 99].map(state_name),
    ['charging', 'discharging', 'empty', 'full', 'pending-charge', 'pending-discharge', 'unknown', 'unknown'],
  )
})

test('duration text never renders a negative or zero time', () => {
  assert.equal(duration_text(null), '')
  assert.equal(duration_text(0), '')
  assert.equal(duration_text(-30), '')
  assert.equal(duration_text(900), '15m')
  assert.equal(duration_text(3600), '1h')
  assert.equal(duration_text(13_500), '3h 45m')
})

test('the idle bar element keeps its percent and charging tone meaning', async () => {
  const { provider } = await fixture()
  assert.equal(provider.id, 'energy')
  assert.equal(provider.title, 'Energy')
  assert.equal(provider.interval, 30_000)
  assert.deepEqual(provider.element(), {
    text: '󰁹 87',
    tone: 'good',
    title: '87% · discharging · 3h 45m left',
  })
})

test('the menu reports charge, health, power profiles and sleep policy', async () => {
  const { provider } = await fixture()
  const model = provider.menu()
  assert.equal(model.subtitle, '87% · discharging · 3h 45m left')
  assert.equal(model.footer, 'upower · logind')

  const meter = section_of(model, 'Charge').items.find((entry) => entry.kind === 'meter')
  assert.deepEqual([meter.label, meter.value, meter.trailing, meter.tone], ['Charge', 0.87, '87%', 'good'])
  assert.equal(item_of(model, 'Rate').trailing, '12.0 W')
  assert.equal(item_of(model, 'Time').trailing, '3h 45m left')
  assert.equal(item_of(model, 'Power source').trailing, 'Battery')

  assert.equal(item_of(model, 'Capacity').trailing, '87%')
  assert.equal(item_of(model, 'Health').trailing, '87%')
  assert.equal(item_of(model, 'Wear').trailing, '13%')
  assert.equal(item_of(model, 'Cycles').trailing, '100')
  assert.equal(item_of(model, 'Design').trailing, '60.0 Wh')
  assert.equal(item_of(model, 'Full').trailing, '52.0 Wh')
  assert.equal(item_of(model, 'Voltage').trailing, '12.00 V')
  assert.equal(item_of(model, 'Current').trailing, '1.00 A')
  assert.equal(item_of(model, 'Charge limit').trailing, '80%')

  const power = section_of(model, 'Power').items
  assert.deepEqual(power.map((entry) => entry.label), ['Power saver', 'Balanced', 'Performance'])
  assert.deepEqual(power.map((entry) => entry.checked), [false, true, false])
  assert.equal(row_of(model, 'profile:performance').disabled, false)

  assert.equal(row_of(model, 'power:suspend').disabled, false)
  assert.equal(row_of(model, 'power:hibernate').disabled, true)
  assert.equal(row_of(model, 'power:hibernate').detail, 'unavailable (no)')
  assert.equal(row_of(model, 'power:reboot').disabled, false)
  assert.equal(row_of(model, 'power:poweroff').disabled, false)
  assert.equal(item_of(model, 'Lid switch').trailing, 'suspend')
  assert.equal(item_of(model, 'Power key').trailing, 'poweroff')

  const inhibitor = section_of(model, 'Inhibitors').items[0]
  assert.equal(inhibitor.label, 'dominux')
  assert.equal(inhibitor.detail, 'sleep · tray · block')
  assert.equal(inhibitor.trailing, 'pid 4242')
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
      (rule) =>
        rule.path === LOGIND_PATH && rule.interface === LOGIND_IFACE && rule.member === 'PrepareForSleep',
    ),
  )
  assert.ok(
    rules.some(
      (rule) =>
        rule.path === PROFILES_PATH && rule.interface === PROPERTIES && rule.member === 'PropertiesChanged',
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
  assert.equal(provider.element().text, '󰁹 41')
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
  assert.equal(provider.element().text, '󰁹 87')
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
  assert.equal(section_of(provider.menu(), 'Sleep').items.length > 0, true)
})

test('power off asks first and only calls logind on confirmation', async () => {
  const { bus, provider } = await fixture()
  await provider.act('power:poweroff')
  assert.equal(calls_to(bus, 'PowerOff').length, 0)
  const confirm = provider.menu()
  assert.equal(item_of(confirm, 'Power off now?').tone, 'warn')
  assert.equal(row_of(confirm, 'power:confirm:poweroff').label, 'Power off')
  assert.equal(row_of(confirm, 'nav:back').label, 'Cancel')

  await provider.act('power:confirm:poweroff')
  const call = calls_to(bus, 'PowerOff')[0]
  assert.deepEqual([call.interface, call.signature, call.body], [LOGIND_IFACE, 'b', [false]])
  assert.equal(section_of(provider.menu(), 'Sleep') !== null, true)
})

test('reboot confirmation can be cancelled with nav:back', async () => {
  const { bus, provider } = await fixture()
  await provider.act('power:reboot')
  assert.equal(item_of(provider.menu(), 'Reboot now?').tone, 'warn')
  await provider.act('nav:back')
  assert.equal(calls_to(bus, 'Reboot').length, 0)
  assert.equal(item_of(provider.menu(), 'Reboot now?'), null)
  assert.equal(row_of(provider.menu(), 'power:reboot').disabled, false)
})

test('hibernate is disabled when CanHibernate says no', async () => {
  const { bus, provider } = await fixture()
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
  assert.equal(row_of(provider.menu(), 'sleep:inhibit:off').detail, 'sleep · dominux power panel')

  await provider.act('sleep:inhibit:off')
  assert.deepEqual(closed, [42])
  assert.equal(row_of(provider.menu(), 'sleep:inhibit:on').checked, false)
})

test('battery details open and close through the shared menu contract', async () => {
  const { provider } = await fixture()
  assert.equal(section_of(provider.menu(), 'Battery details'), null)
  await provider.act('battery:details')
  const details = section_of(provider.menu(), 'Battery details')
  assert.equal(item_of(provider.menu(), 'Model').trailing, 'Fake battery')
  assert.equal(item_of(provider.menu(), 'Native path').trailing, '/sys/class/power_supply/BAT0')
  assert.equal(item_of(provider.menu(), 'Rechargeable').trailing, 'yes')
  assert.equal(row_of(provider.menu(), 'nav:back').label, 'Back')
  assert.equal(details.items.some((entry) => entry.label === 'Fake battery'), true)
  await provider.act('nav:back')
  assert.equal(section_of(provider.menu(), 'Battery details'), null)
})

test('no D-Bus still renders a dim element and a read-only sysfs profile list', async () => {
  const provider = create_energy({
    bus: null,
    interval: 30_000,
    connect: async () => new Error('no socket'),
    read_profile_sysfs: async () => ({ current: 'balanced', choices: ['low-power', 'balanced', 'performance'] }),
    read_threshold: async () => null,
  })
  await provider.refresh(1)
  assert.deepEqual(provider.element(), { text: '󰂃 --', tone: 'dim', title: 'No power supply' })
  const model = provider.menu()
  assert.equal(item_of(model, 'UPower unavailable').tone, 'bad')
  assert.equal(item_of(model, 'Balanced').checked, true)
  assert.equal(item_of(model, 'Balanced').disabled, true)
  assert.equal(item_of(model, 'Balanced').detail, 'read-only (no PowerProfiles daemon)')
  assert.equal(row_of(model, 'power:suspend').disabled, true)
})
