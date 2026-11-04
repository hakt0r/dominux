// net actions — every intent becomes an exact NetworkManager method call.
// The fake bus records calls and returns property maps; no daemon is involved.

import { test, assert } from 'test:runner'
import { create_net } from '../src/tray/net/index.js'

const NM = 'org.freedesktop.NetworkManager'
const NM_PATH = '/org/freedesktop/NetworkManager'
const WIRELESS = `${NM}.Device.Wireless`
const SETTINGS_CONN = `${NM}.Settings.Connection`

const nm = NM_PATH
const device = (n) => `${NM_PATH}/Devices/${n}`
const ap = (n) => `${NM_PATH}/AccessPoints/${n}`
const active = (n) => `${NM_PATH}/ActiveConnection/${n}`
const profile = (n) => `${NM_PATH}/Settings/${n}`
const ip4 = (n) => `${NM_PATH}/IP4Config/${n}`

const BYTES = new TextEncoder()
const bytes = (value) => BYTES.encode(value)
const variant = (signature, value) => ({ signature, value })
const section = (values) => new Map(values.map(([key, value, signature = 's']) => [key, variant(signature, value)]))

const manager = (overrides = {}) =>
  new Map([
    ['Devices', [device(1)]],
    ['ActiveConnections', [active(1)]],
    ['PrimaryConnection', active(1)],
    ['WirelessEnabled', true],
    ['Connectivity', 4],
    ['State', 70],
    ...Object.entries(overrides),
  ])

const wifi_device = (overrides = {}) =>
  new Map([
    ['Interface', 'wlan0'],
    ['DeviceType', 2],
    ['State', 100],
    ['ActiveConnection', active(1)],
    ['Ip4Config', ip4(1)],
    ['InterfaceFlags', 0x10000],
    ...Object.entries(overrides),
  ])

const wireless = (points) =>
  new Map([
    ['AccessPoints', points],
    ['ActiveAccessPoint', points[0]],
    ['LastScan', 1],
  ])

const access_point = (ssid, overrides = {}) =>
  new Map([
    ['Ssid', bytes(ssid)],
    ['Strength', 72],
    ['Frequency', 5180],
    ['Flags', 0],
    ['WpaFlags', 0],
    ['RsnFlags', 0x100],
    ...Object.entries(overrides),
  ])

const active_connection = (overrides = {}) =>
  new Map([
    ['Connection', profile(1)],
    ['Id', 'Home'],
    ['Uuid', 'uuid-home'],
    ['Type', '802-11-wireless'],
    ['Devices', [device(1)]],
    ['State', 2],
    ['Default', true],
    ['Ip4Config', ip4(1)],
    ...Object.entries(overrides),
  ])

const address = () =>
  new Map([
    ['AddressData', [new Map([['address', variant('s', '192.168.1.42')], ['prefix', variant('u', 24)]])]],
  ])

const home_profile = () =>
  new Map([
    ['connection', section([
      ['id', 'Home'],
      ['uuid', 'uuid-home'],
      ['type', '802-11-wireless'],
      ['autoconnect', true, 'b'],
    ])],
    ['802-11-wireless', new Map([['ssid', variant('ay', bytes('Home'))]])],
    ['802-11-wireless-security', section([['key-mgmt', 'wpa-psk']])],
  ])

const dbus_error = (name, message = 'failed') => {
  const error = new Error(`${name}: ${message}`)
  error.name = name
  return error
}

const fake_bus = ({ properties, settings = new Map(), responses = {}, calls = [] }) => {
  const queues = new Map(Object.entries(responses))
  const bus = {
    calls,
    sets: [],
    connected: true,
    async get_all_properties(options) {
      calls.push({ kind: 'get_all', ...options })
      const value = properties.get(`${options.path}|${options.interface}`) ?? properties.get(options.path)
      return value === undefined ? new Error(`missing ${options.path}`) : value
    },
    async set_property(options) {
      bus.sets.push({ kind: 'set', ...options })
      return undefined
    },
    async call(request) {
      calls.push({ kind: 'call', ...request })
      const queue = queues.get(request.member)
      if (Array.isArray(queue) && queue.length > 0) return queue.shift()
      if (queue instanceof Error) return queue
      return default_reply(request, settings)
    },
    on(rule) {
      calls.push({ kind: 'on', rule })
      return () => {}
    },
  }
  return bus
}

const default_reply = (request, settings) => {
  if (request.member === 'ListConnections') return [[...settings.keys()]]
  if (request.member === 'GetSettings') return [settings.get(request.path)]
  if (request.member === 'ActivateConnection') return [active(2)]
  if (request.member === 'AddAndActivateConnection2') return [profile(2), active(2), new Map()]
  return []
}

const wifi_fixture = (overrides = {}) => {
  const points = [ap(1), ap(2), ap(3)]
  return fake_bus({
    properties: new Map([
      [nm, manager(overrides.manager)],
      [device(1), wifi_device(overrides.device)],
      [`${device(1)}|${WIRELESS}`, wireless(points)],
      [ip4(1), address()],
      [ap(1), access_point('Home')],
      [ap(2), access_point('Cafe', { Flags: 0, RsnFlags: 0, WpaFlags: 0, Strength: 30, Frequency: 2412 })],
      [ap(3), access_point('Secure', { Strength: 55, Frequency: 2412 })],
      [active(1), active_connection()],
    ]),
    settings: new Map([[profile(1), home_profile()]]),
    responses: overrides.responses,
    calls: overrides.calls,
  })
}

const wired_fixture = ({ active_connection_path = '/' } = {}) =>
  fake_bus({
    properties: new Map([
      [
        nm,
        manager({
          Devices: [device(1)],
          ActiveConnections: active_connection_path === '/' ? [] : [active(1)],
          PrimaryConnection: active_connection_path,
          WirelessEnabled: false,
        }),
      ],
      [
        device(1),
        new Map([
          ['Interface', 'eth0'],
          ['DeviceType', 1],
          ['State', active_connection_path === '/' ? 30 : 100],
          ['ActiveConnection', active_connection_path],
          ['Ip4Config', active_connection_path === '/' ? '/' : ip4(1)],
          ['InterfaceFlags', 0x10000],
        ]),
      ],
      [ip4(1), address()],
      [active(1), active_connection({ Type: '802-3-ethernet', Id: 'Wired', Uuid: 'uuid-wired', Devices: [device(1)] })],
    ]),
  })

const provider_of = async (bus) => {
  const provider = create_net({ bus })
  await provider.refresh(0)
  bus.calls.length = 0
  return provider
}

const calls = (bus, member) => bus.calls.filter((entry) => entry.kind === 'call' && entry.member === member)
const rows = (model) => model.sections.flatMap((entry) => entry.items)
const by_action = (model, action) => rows(model).find((entry) => entry.action === action)

await test('wifi on and off set WirelessEnabled as a boolean property', async () => {
  const bus = wifi_fixture()
  const provider = await provider_of(bus)

  await provider.act('wifi:on')
  assert.deepEqual(bus.sets[0], {
    kind: 'set',
    destination: NM,
    path: NM_PATH,
    interface: NM,
    name: 'WirelessEnabled',
    signature: 'b',
    value: true,
  })

  await provider.act('wifi:off')
  assert.equal(bus.sets[1].value, false)
  assert.equal(bus.sets[1].name, 'WirelessEnabled')
})

await test('rescan targets the Wi-Fi device and carries an optional SSID', async () => {
  const bus = wifi_fixture()
  const provider = await provider_of(bus)

  await provider.act('wifi:rescan')
  const plain = calls(bus, 'RequestScan')[0]
  assert.equal(plain.path, device(1))
  assert.equal(plain.interface, WIRELESS)
  assert.equal(plain.signature, 'a{sv}')
  assert.equal(plain.body[0].size, 0)

  bus.calls.length = 0
  await provider.act('wifi:rescan', { ssid: 'Cafe' })
  const with_ssid = calls(bus, 'RequestScan')[0]
  assert.deepEqual(with_ssid.body[0].get('ssid'), { signature: 'ay', value: bytes('Cafe') })
})

await test('ScanNotAllowed is ignored quietly', async () => {
  const bus = wifi_fixture({
    responses: { RequestScan: dbus_error(`${WIRELESS}.ScanNotAllowed`, 'try later') },
  })
  const provider = await provider_of(bus)
  await provider.act('wifi:rescan')
  assert.equal(calls(bus, 'RequestScan').length, 1)
  assert.equal(rows(provider.menu()).some((entry) => entry.tone === 'bad'), false)
})

await test('a saved profile activates through ActivateConnection', async () => {
  const bus = wifi_fixture()
  const provider = await provider_of(bus)

  await provider.act('wifi:connect:Home')
  const request = calls(bus, 'ActivateConnection')[0]
  assert.deepEqual(request, {
    kind: 'call',
    destination: NM,
    path: NM_PATH,
    interface: NM,
    member: 'ActivateConnection',
    signature: 'ooo',
    body: [profile(1), device(1), ap(1)],
  })
  assert.equal(calls(bus, 'AddAndActivateConnection2').length, 0)
})


await test('forget deletes the settings profile', async () => {
  const bus = wifi_fixture()
  const provider = await provider_of(bus)

  await provider.act('wifi:forget:uuid-home')
  const request = calls(bus, 'Delete')[0]
  assert.equal(request.path, profile(1))
  assert.equal(request.interface, SETTINGS_CONN)
})

await test('autoconnect patches the raw settings and calls Update', async () => {
  const bus = wifi_fixture()
  const provider = await provider_of(bus)

  await provider.act('wifi:autoconnect:uuid-home:off')
  const update = calls(bus, 'Update')[0]
  assert.equal(update.path, profile(1))
  assert.equal(update.signature, 'a{sa{sv}}')
  assert.deepEqual(update.body[0].get('connection').get('autoconnect'), { signature: 'b', value: false })
  assert.equal(update.body[0].get('802-11-wireless').get('ssid').signature, 'ay')
})

await test('disconnect deactivates the active WiFi connection', async () => {
  const bus = wifi_fixture()
  const provider = await provider_of(bus)

  await provider.act('wifi:disconnect')
  const request = calls(bus, 'DeactivateConnection')[0]
  assert.equal(request.signature, 'o')
  assert.deepEqual(request.body, [active(1)])
})

await test('a profile action opens the saved network details', async () => {
  const bus = wifi_fixture()
  const provider = await provider_of(bus)

  await provider.act('wifi:profile:uuid-home')
  const detail = provider.menu().sections.find((entry) => entry.title === 'Saved network')
  assert.ok(detail !== undefined)
  assert.ok(detail.items.some((entry) => entry.action === 'wifi:forget:uuid-home'))
  assert.ok(detail.items.some((entry) => entry.action === 'wifi:autoconnect:uuid-home:off'))
  assert.ok(detail.items.some((entry) => entry.action === 'nav:back'))
})

await test('nav:back clears the pending dialog', async () => {
  const bus = wifi_fixture()
  const provider = await provider_of(bus)

  await provider.act('wifi:connect:Secure')
  assert.equal(rows(provider.menu()).some((entry) => entry.kind === 'secret'), true)
  await provider.act('nav:back')
  assert.equal(rows(provider.menu()).some((entry) => entry.kind === 'secret'), false)
})

await test('wired connect adds and activates an ethernet profile', async () => {
  const bus = wired_fixture()
  const provider = await provider_of(bus)

  await provider.act('wired:connect')
  const request = calls(bus, 'AddAndActivateConnection2')[0]
  assert.equal(request.body[1], device(1))
  assert.equal(request.body[2], '/')
  assert.equal(request.body[3].get('persist').value, 'volatile')
  assert.equal(request.body[0].get('connection').get('type').value, '802-3-ethernet')
})

await test('wired disconnect deactivates the wired connection', async () => {
  const bus = wired_fixture({ active_connection_path: active(1) })
  const provider = await provider_of(bus)

  await provider.act('wired:disconnect')
  const request = calls(bus, 'DeactivateConnection')[0]
  assert.deepEqual(request.body, [active(1)])
})

await test('unknown actions become a bad label and reach no method', async () => {
  const bus = wifi_fixture()
  const provider = await provider_of(bus)

  await provider.act('bogus:nonsense')
  assert.equal(calls(bus, 'ActivateConnection').length, 0)
  const label = rows(provider.menu()).find((entry) => entry.kind === 'label' && entry.tone === 'bad')
  assert.equal(label.label, 'unknown action: bogus:nonsense')
})

await test('airplane mode disables Wi-Fi and WWAN together', async () => {
  const bus = wifi_fixture({ manager: { WwanEnabled: true } })
  const provider = await provider_of(bus)

  assert.equal(by_action(provider.menu(), 'net:airplane:on').checked, false)
  await provider.act('net:airplane:on')
  assert.deepEqual(
    bus.sets.map((entry) => [entry.name, entry.value]),
    [['WirelessEnabled', false], ['WwanEnabled', false]],
  )
})

await test('airplane mode without WWAN only touches Wi-Fi', async () => {
  const bus = wifi_fixture()
  const provider = await provider_of(bus)

  await provider.act('net:airplane:on')
  assert.equal(bus.sets.length, 1)
  assert.equal(bus.sets[0].name, 'WirelessEnabled')
})

await test('the edit dialog prefills the profile and writes real ipv4/ipv6 keys', async () => {
  const bus = wifi_fixture()
  const provider = await provider_of(bus)

  await provider.act('wifi:edit:uuid-home')
  const model = provider.menu()
  assert.equal(model.subtitle, 'Edit connection')
  assert.equal(by_action(model, 'wifi:save:uuid-home').label, 'Save')
  assert.equal(by_action(model, 'nav:back').label, 'Cancel')
  assert.ok(rows(model).length <= 10, `edit dialog stays compact, got ${rows(model).length}`)
  assert.equal(rows(model).find((entry) => entry.name === 'name').value, 'Home')
  assert.equal(rows(model).find((entry) => entry.name === 'autoconnect').options.find((e) => e.checked).value, 'yes')
  assert.equal(rows(model).find((entry) => entry.name === 'ipv4_method').options.find((e) => e.checked).value, 'auto')
  assert.equal(rows(model).find((entry) => entry.name === 'ipv6_method').options.find((e) => e.checked).value, 'auto')

  await provider.act('wifi:save:uuid-home', {
    name: 'Home 5G',
    autoconnect: 'no',
    ipv4_method: 'manual',
    ipv4_address: '10.0.0.10/24',
    ipv4_gateway: '10.0.0.1',
    ipv4_dns: '1.1.1.1 8.8.8.8',
    ipv6_method: 'manual',
    ipv6_address: '2a02::10/64',
    ipv6_gateway: '2a02::1',
    ipv6_dns: '2606:4700::1111',
  })

  const update = calls(bus, 'Update')[0]
  assert.equal(update.path, profile(1))
  assert.equal(update.signature, 'a{sa{sv}}')
  const settings = update.body[0]
  assert.equal(settings.get('connection').get('id').value, 'Home 5G')
  assert.equal(settings.get('connection').get('autoconnect').value, false)
  assert.equal(settings.get('ipv4').get('method').value, 'manual')
  assert.equal(settings.get('ipv4').get('gateway').value, '10.0.0.1')
  assert.deepEqual(settings.get('ipv4').get('dns').value, ['1.1.1.1', '8.8.8.8'])
  assert.equal(settings.get('ipv4').get('address-data').signature, 'aa{sv}')
  assert.equal(settings.get('ipv4').get('address-data').value[0].get('address').value, '10.0.0.10')
  assert.equal(settings.get('ipv6').get('method').value, 'manual')
  assert.equal(settings.get('ipv6').get('gateway').value, '2a02::1')
  assert.deepEqual(settings.get('ipv6').get('dns').value, ['2606:4700::1111'])
  assert.equal(settings.get('ipv6').get('address-data').value[0].get('address').value, '2a02::10')
  assert.equal(rows(provider.menu()).some((entry) => entry.name === 'name'), false, 'the dialog closes after save')
})

await test('choosing manual without an address reopens the manual fields', async () => {
  const bus = wifi_fixture()
  const provider = await provider_of(bus)

  await provider.act('wifi:edit:uuid-home')
  await provider.act('wifi:save:uuid-home', { ipv4_method: 'manual', ipv6_method: 'auto' })

  assert.equal(calls(bus, 'Update').length, 0)
  assert.ok(rows(provider.menu()).find((entry) => entry.name === 'ipv4_address'))
  assert.ok(rows(provider.menu()).find((entry) => entry.name === 'ipv4_gateway'))
  assert.ok(rows(provider.menu()).find((entry) => entry.name === 'ipv4_dns'))
  const method = rows(provider.menu()).find((entry) => entry.name === 'ipv4_method')
  assert.equal(method.options.find((entry) => entry.checked).value, 'manual')
  const error = rows(provider.menu()).find((entry) => entry.kind === 'label' && entry.tone === 'bad')
  assert.ok(error.label.includes('IPv4'))
  assert.ok(rows(provider.menu()).length <= 10)
})

