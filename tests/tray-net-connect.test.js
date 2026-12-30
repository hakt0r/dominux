// net connection intents — open networks, password dialogs, saved-profile
// preference and the volatile retry after a failed permanent create.

import { assert, test } from 'test:runner'
import { create_net } from '../src/tray/net/index.js'

const NM = 'org.freedesktop.NetworkManager'
const NM_PATH = '/org/freedesktop/NetworkManager'
const WIRELESS = `${NM}.Device.Wireless`

const nm = NM_PATH
const device = (n) => `${NM_PATH}/Devices/${n}`
const ap = (n) => `${NM_PATH}/AccessPoints/${n}`
const active = (n) => `${NM_PATH}/ActiveConnection/${n}`
const profile = (n) => `${NM_PATH}/Settings/${n}`
const ip4 = (n) => `${NM_PATH}/IP4Config/${n}`

const bytes = (value) => new TextEncoder().encode(value)
const variant = (signature, value) => ({ signature, value })
const section = (values) => new Map(values.map(([key, value, signature = 's']) => [key, variant(signature, value)]))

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

const active_connection = () =>
  new Map([
    ['Connection', profile(1)],
    ['Id', 'Home'],
    ['Uuid', 'uuid-home'],
    ['Type', '802-11-wireless'],
    ['Devices', [device(1)]],
    ['State', 2],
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
      section([
        ['id', 'Home'],
        ['uuid', 'uuid-home'],
        ['type', '802-11-wireless'],
        ['autoconnect', true, 'b'],
      ]),
    ],
    ['802-11-wireless', new Map([['ssid', variant('ay', bytes('Home'))]])],
    ['802-11-wireless-security', section([['key-mgmt', 'wpa-psk']])],
  ])

const dbus_error = (name, message = 'failed') => {
  const error = new Error(`${name}: ${message}`)
  error.name = name
  return error
}

const fixture = (responses = {}) => {
  const queues = new Map(Object.entries(responses))
  const calls = []
  return {
    calls,
    connected: true,
    async get_all_properties(options) {
      calls.push({ kind: 'get_all', ...options })
      if (options.path === nm) return manager()
      if (options.path === device(1) && options.interface === WIRELESS) {
        return wireless([ap(1), ap(2), ap(3)])
      }
      if (options.path === device(1)) return wifi_device()
      if (options.path === ip4(1)) return address()
      if (options.path === ap(1)) return access_point('Home')
      if (options.path === ap(2)) return access_point('Cafe', { RsnFlags: 0, Strength: 30, Frequency: 2412 })
      if (options.path === ap(3)) return access_point('Secure', { Strength: 55, Frequency: 2412 })
      if (options.path === active(1)) return active_connection()
      return new Error(`missing ${options.path}`)
    },
    async call(request) {
      calls.push({ kind: 'call', ...request })
      const queue = queues.get(request.member)
      if (Array.isArray(queue) && queue.length > 0) return queue.shift()
      if (queue instanceof Error) return queue
      if (request.member === 'ListConnections') return [[profile(1)]]
      if (request.member === 'GetSettings') return [home_profile()]
      if (request.member === 'ActivateConnection') return [active(2)]
      if (request.member === 'AddAndActivateConnection') return [profile(2), active(2)]
      if (request.member === 'AddAndActivateConnection2') return [profile(2), active(2), new Map()]
      return []
    },
    on(rule) {
      calls.push({ kind: 'on', rule })
      return () => {}
    },
  }
}

const provider_of = async (responses) => {
  const bus = fixture(responses)
  const provider = create_net({ bus })
  await provider.refresh(0)
  bus.calls.length = 0
  return { bus, provider }
}

const adds = (bus) => bus.calls.filter((entry) => entry.kind === 'call' && entry.member === 'AddAndActivateConnection2')
const rows = (model) => model.sections.flatMap((entry) => entry.items)
const by_action = (model, action) => rows(model).find((entry) => entry.action === action)
const persist_of = (request) => request.body[3].get('persist').value

await test('an open network is added volatile with generated settings', async () => {
  const { bus, provider } = await provider_of()
  await provider.act('wifi:connect:Cafe')

  const request = adds(bus)[0]
  assert.equal(request.signature, 'a{sa{sv}}ooa{sv}')
  assert.equal(request.body[1], device(1))
  assert.equal(request.body[2], ap(2))
  assert.equal(persist_of(request), 'volatile')

  const settings = request.body[0]
  assert.equal(settings.get('connection').get('type').value, '802-11-wireless')
  assert.deepEqual(settings.get('802-11-wireless').get('ssid'), { signature: 'ay', value: bytes('Cafe') })
  assert.equal(settings.has('802-11-wireless-security'), false)
  assert.equal(settings.get('ipv4').get('method').value, 'auto')
})

await test('a secured network without a key asks for the password first', async () => {
  const { bus, provider } = await provider_of()
  await provider.act('wifi:connect:Secure')
  assert.equal(adds(bus).length, 0)

  const model = provider.menu()
  const secret = rows(model).find((entry) => entry.kind === 'secret')
  assert.equal(secret.name, 'psk')
  assert.equal(secret.label, 'Password')
  assert.equal(by_action(model, 'wifi:connect').label, 'Connect')
  assert.equal(by_action(model, 'nav:back').action, 'nav:back')
})

await test('submitting the dialog builds a complete WPA2 settings dictionary', async () => {
  const { bus, provider } = await provider_of()
  await provider.act('wifi:connect:Secure')
  await provider.act('wifi:connect', { ssid: 'Secure', psk: 'hunter2' })

  const request = adds(bus)[0]
  const security = request.body[0].get('802-11-wireless-security')
  assert.equal(security.get('key-mgmt').value, 'wpa-psk')
  assert.equal(security.get('psk').value, 'hunter2')
  assert.equal(persist_of(request), 'volatile')
  assert.equal(rows(provider.menu()).some((entry) => entry.kind === 'secret'), false)
})

await test('a requested save tries permanent and retries volatile once', async () => {
  const { bus, provider } = await provider_of({
    AddAndActivateConnection2: [
      dbus_error('org.freedesktop.NetworkManager.Error', 'disk full'),
      [profile(2), active(2), new Map()],
    ],
  })
  await provider.act('wifi:connect:Secure', { ssid: 'Secure', psk: 'hunter2', save: 'yes' })

  const requests = adds(bus)
  assert.equal(requests.length, 2)
  assert.deepEqual(requests.map(persist_of), ['disk', 'volatile'])
  assert.equal(rows(provider.menu()).some((entry) => entry.tone === 'bad'), false)
})

await test('an older daemon falls back to AddAndActivateConnection', async () => {
  const { bus, provider } = await provider_of({
    AddAndActivateConnection2: dbus_error('org.freedesktop.DBus.Error.UnknownMethod'),
  })
  await provider.act('wifi:connect:Cafe')

  const legacy = bus.calls.find((entry) => entry.kind === 'call' && entry.member === 'AddAndActivateConnection')
  assert.equal(legacy.signature, 'a{sa{sv}}oo')
  assert.equal(legacy.body[1], device(1))
  assert.equal(legacy.body[2], ap(2))
})

await test('a failing connect surfaces NetworkManager text and never throws', async () => {
  const { bus, provider } = await provider_of({
    AddAndActivateConnection2: dbus_error('org.freedesktop.NetworkManager.Device.NotActive', 'no carrier'),
  })
  await provider.act('wifi:connect:Cafe')

  const label = rows(provider.menu()).find((entry) => entry.kind === 'label' && entry.tone === 'bad')
  assert.ok(label.label.includes('no carrier'))
  assert.equal(label.label.includes('org.freedesktop'), false)
  assert.equal(adds(bus).length, 1)
})
