// net actions — every intent becomes an exact NetworkManager method call.
// The fake bus records calls and returns property maps; no daemon is involved.

import { create_net } from '../src/tray/net/index.js'

const NM = 'org.freedesktop.NetworkManager'
const NM_PATH = '/org/freedesktop/NetworkManager'
const WIRELESS = `${NM}.Device.Wireless`
const SETTINGS_CONN = `${NM}.Settings.Connection`

const nm = NM_PATH
const device = (n) => `${NM_PATH}/Devices/${n}`
const ap = (n) => `${NM_PATH}/AccessPoint/${n}`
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

const fake_bus = ({ properties, settings = new Map(), responses = {}, calls = [], handlers = [] }) => {
  const queues = new Map(Object.entries(responses))
  const bus = {
    calls,
    handlers,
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
    on(rule, handler) {
      handlers.push({ rule, handler })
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
  const devices = overrides.modem ? [device(1), device(2)] : [device(1)]
  const modem = overrides.modem ? [[device(2), modem_device()]] : []
  return fake_bus({
    properties: new Map([
      [nm, manager({ Devices: devices, ...overrides.manager })],
      [device(1), wifi_device(overrides.device)],
      [`${device(1)}|${WIRELESS}`, wireless(points)],
      [ip4(1), address()],
      [ap(1), access_point('Home')],
      [ap(2), access_point('Cafe', { Flags: 0, RsnFlags: 0, WpaFlags: 0, Strength: 30, Frequency: 2412 })],
      [ap(3), access_point('Secure', { Strength: 55, Frequency: 2412 })],
      [active(1), active_connection()],
      ...modem,
    ]),
    settings: new Map([[profile(1), home_profile()]]),
    responses: overrides.responses,
    calls: overrides.calls,
  })
}

const wired_device = (overrides = {}) =>
  new Map([
    ['Interface', 'eth0'],
    ['DeviceType', 1],
    ['State', 100],
    ['ActiveConnection', active(1)],
    ['Ip4Config', ip4(1)],
    ['InterfaceFlags', 0x10000],
    ...Object.entries(overrides),
  ])

const modem_device = (overrides = {}) =>
  new Map([
    ['Interface', 'wwan0'],
    ['DeviceType', 8],
    ['State', 30],
    ['ActiveConnection', '/'],
    ['Ip4Config', '/'],
    ['InterfaceFlags', 0],
    ...Object.entries(overrides),
  ])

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
        wired_device({
          State: active_connection_path === '/' ? 30 : 100,
          ActiveConnection: active_connection_path,
          Ip4Config: active_connection_path === '/' ? '/' : ip4(1),
        }),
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

export {
  access_point,
  active,
  active_connection,
  address,
  ap,
  by_action,
  BYTES,
  bytes,
  calls,
  dbus_error,
  default_reply,
  device,
  fake_bus,
  home_profile,
  ip4,
  manager,
  modem_device,
  NM,
  nm,
  NM_PATH,
  profile,
  provider_of,
  rows,
  section,
  SETTINGS_CONN,
  variant,
  wifi_device,
  wifi_fixture,
  wired_device,
  wired_fixture,
  WIRELESS,
  wireless,
}
