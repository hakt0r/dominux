// net signals — PropertiesChanged and Settings notifications drive the
// provider; the timer is only a debounced reconciliation, never the source.

import { assert, test } from 'test:runner'
import { create_net } from '../src/tray/net/index.js'

const NM = 'org.freedesktop.NetworkManager'
const NM_PATH = '/org/freedesktop/NetworkManager'
const WIRELESS = `${NM}.Device.Wireless`
const SETTINGS = `${NM}.Settings`
const PROPS = 'org.freedesktop.DBus.Properties'

const nm = NM_PATH
const settings = `${NM_PATH}/Settings`
const device = (n) => `${NM_PATH}/Devices/${n}`
const ap = (n) => `${NM_PATH}/AccessPoint/${n}`
const active = (n) => `${NM_PATH}/ActiveConnection/${n}`
const profile = (n) => `${NM_PATH}/Settings/${n}`
const ip4 = (n) => `${NM_PATH}/IP4Config/${n}`

const bytes = (value) => new TextEncoder().encode(value)
const variant = (signature, value) => ({ signature, value })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const manager = () =>
  new Map([
    ['Devices', [device(1)]],
    ['ActiveConnections', [active(1)]],
    ['PrimaryConnection', active(1)],
    ['WirelessEnabled', true],
    ['Connectivity', 4],
    ['State', 70],
  ])

const wifi_device = () =>
  new Map([
    ['Interface', 'wlan0'],
    ['DeviceType', 2],
    ['State', 100],
    ['ActiveConnection', active(1)],
    ['Ip4Config', ip4(1)],
    ['InterfaceFlags', 0x10000],
  ])

const wireless = () =>
  new Map([
    ['AccessPoints', [ap(1)]],
    ['ActiveAccessPoint', ap(1)],
    ['LastScan', 1],
  ])

const access_point = () =>
  new Map([
    ['Ssid', bytes('Home')],
    ['Strength', 72],
    ['Frequency', 5180],
    ['Flags', 0],
    ['WpaFlags', 0],
    ['RsnFlags', 0x100],
  ])

const active_connection = (state = 2) =>
  new Map([
    ['Connection', profile(1)],
    ['Id', 'Home'],
    ['Uuid', 'uuid-home'],
    ['Type', '802-11-wireless'],
    ['Devices', [device(1)]],
    ['State', state],
    ['Default', true],
    ['Ip4Config', ip4(1)],
  ])

const address = () =>
  new Map([
    ['AddressData', [new Map([['address', variant('s', '192.168.1.42')], ['prefix', variant('u', 24)]])]],
  ])

const home_profile = () =>
  new Map([
    [
      'connection',
      new Map([
        ['id', variant('s', 'Home')],
        ['uuid', variant('s', 'uuid-home')],
        ['type', variant('s', '802-11-wireless')],
      ]),
    ],
    ['802-11-wireless', new Map([['ssid', variant('ay', bytes('Home'))]])],
  ])

const fake_bus = ({ active_state = 2, calls = [], handlers = [] } = {}) => ({
  calls,
  handlers,
  sets: [],
  connected: true,
  async get_all_properties(options) {
    calls.push({ kind: 'get_all', ...options })
    if (options.path === nm) return manager()
    if (options.path === device(1) && options.interface === WIRELESS) return wireless()
    if (options.path === device(1)) return wifi_device()
    if (options.path === ap(1)) return access_point()
    if (options.path === active(1)) return active_connection(active_state)
    if (options.path === ip4(1)) return address()
    return new Error(`missing ${options.path}`)
  },
  async set_property(options) {
    this.sets.push(options)
    return undefined
  },
  async call(request) {
    calls.push({ kind: 'call', ...request })
    if (request.member === 'ListConnections') return [[profile(1)]]
    if (request.member === 'GetSettings') return [home_profile()]
    if (request.member === 'DeactivateConnection') return []
    return []
  },
  on(rule, handler) {
    handlers.push({ rule, handler })
    return () => {}
  },
})

const provider_of = async (bus, options = {}) => {
  const provider = create_net({ bus, debounce_ms: 5, activation_timeout: 100, ...options })
  await provider.refresh(0)
  bus.calls.length = 0
  return provider
}

const rows = (model) => model.sections.flatMap((entry) => entry.items)
const by_action = (model, action) => rows(model).find((entry) => entry.action === action)
const list_calls = (bus) =>
  bus.calls.filter((entry) => entry.kind === 'call' && entry.member === 'ListConnections').length

await test('the provider subscribes to the manager, device, AP, active and settings paths', async () => {
  const bus = fake_bus()
  await provider_of(bus)
  assert.deepEqual(
    bus.handlers.map((entry) => entry.rule),
    [
      { path: nm, interface: PROPS, member: 'PropertiesChanged' },
      { path: nm, interface: NM, member: 'DeviceAdded' },
      { path: nm, interface: NM, member: 'DeviceRemoved' },
      { path_namespace: `${NM_PATH}/Devices`, interface: PROPS, member: 'PropertiesChanged' },
      { path_namespace: `${NM_PATH}/Devices`, interface: WIRELESS, member: 'AccessPointAdded' },
      { path_namespace: `${NM_PATH}/Devices`, interface: WIRELESS, member: 'AccessPointRemoved' },
      { path_namespace: `${NM_PATH}/AccessPoint`, interface: PROPS, member: 'PropertiesChanged' },
      { path_namespace: `${NM_PATH}/ActiveConnection`, interface: PROPS, member: 'PropertiesChanged' },
      { path: settings, interface: SETTINGS, member: 'NewConnection' },
      { path: settings, interface: SETTINGS, member: 'ConnectionRemoved' },
      {
        path_namespace: settings,
        interface: `${NM}.Settings.Connection`,
        member: 'Updated',
      },
      { path: '/org/freedesktop/DBus', interface: 'org.freedesktop.DBus', member: 'NameOwnerChanged' },
    ],
  )
})

await test('WirelessEnabled changes the toggle without a bus read', async () => {
  const bus = fake_bus()
  const provider = await provider_of(bus)
  assert.equal(by_action(provider.menu(), 'wifi:off').checked, true)

  const rule = bus.handlers[0]
  rule.handler({ path: nm, body: [PROPS, new Map([['WirelessEnabled', variant('b', false)]]), []] })
  assert.equal(by_action(provider.menu(), 'wifi:on').checked, false)
  assert.equal(list_calls(bus), 0)
})

await test('an AP strength change updates the row and the element in place', async () => {
  const bus = fake_bus()
  const provider = await provider_of(bus)
  assert.equal(provider.element().text, '󰤢')

  const rule = bus.handlers.find((entry) => entry.rule.path_namespace === `${NM_PATH}/AccessPoint`)
  rule.handler({ path: ap(1), body: [PROPS, new Map([['Strength', variant('y', 40)]]), []] })
  assert.equal(provider.element().text, '󰤟')
  await provider.act('net:expand:networks')
  assert.equal(by_action(provider.menu(), 'wifi:connect:Home').trailing, '40%')
  assert.equal(list_calls(bus), 0)
})

await test('bursty unknown AP paths coalesce into one debounced reconciliation', async () => {
  const bus = fake_bus()
  await provider_of(bus)
  const rule = bus.handlers.find((entry) => entry.rule.path_namespace === `${NM_PATH}/AccessPoint`)
  rule.handler({ path: ap(8), body: [PROPS, new Map([['Strength', variant('y', 10)]]), []] })
  rule.handler({ path: ap(9), body: [PROPS, new Map([['Strength', variant('y', 20)]]), []] })
  await sleep(25)
  assert.equal(list_calls(bus), 1)
})

await test('Settings.ConnectionRemoved reconciles the saved profiles', async () => {
  const bus = fake_bus()
  await provider_of(bus)
  const rule = bus.handlers.find((entry) => entry.rule.member === 'ConnectionRemoved')
  rule.handler({ path: settings, body: [profile(1)] })
  await sleep(25)
  assert.equal(list_calls(bus), 1)
})

await test('an activating connection that never settles is deactivated with a timeout', async () => {
  const bus = fake_bus({ active_state: 1 })
  const clock = { value: 1000 }
  const provider = await provider_of(bus, { now: () => clock.value, activation_timeout: 100 })

  clock.value = 1200
  const rule = bus.handlers[0]
  rule.handler({ path: nm, body: [PROPS, new Map([['ActiveConnections', variant('ao', [active(1)])]]), []] })
  await sleep(25)

  const deactivate = bus.calls.find((entry) => entry.kind === 'call' && entry.member === 'DeactivateConnection')
  assert.ok(deactivate !== undefined)
  assert.deepEqual(deactivate.body, [active(1)])
  const label = rows(provider.menu()).find((entry) => entry.kind === 'label' && entry.tone === 'bad')
  assert.ok(label.label.includes('timed out'))
})
