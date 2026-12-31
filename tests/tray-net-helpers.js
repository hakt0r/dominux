// net — the NetworkManager provider over a fake D-Bus. No daemon, no shell:
// every fixture is a property map the way `GetAll` and `GetSettings` deliver it.

const NM = '/org/freedesktop/NetworkManager'
const SETTINGS = `${NM}/Settings`
const device = (n) => `${NM}/Devices/${n}`
const ap = (n) => `${NM}/AccessPoint/${n}`
const active = (n) => `${NM}/ActiveConnection/${n}`
const profile = (n) => `${NM}/Settings/${n}`
const ip4 = (n) => `${NM}/IP4Config/${n}`
const ip6 = (n) => `${NM}/IP6Config/${n}`
const WIRELESS = 'org.freedesktop.NetworkManager.Device.Wireless'

const bytes = (value) => new TextEncoder().encode(value)
const variant = (signature, value) => ({ signature, value })
const section_of = (values) => new Map(values.map(([key, value, signature = 's']) => [key, variant(signature, value)]))
const ssid_setting = (value) => new Map([['ssid', variant('ay', bytes(value))]])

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

const wireless = (overrides = {}) =>
  new Map([
    ['AccessPoints', [ap(1), ap(2)]],
    ['ActiveAccessPoint', ap(1)],
    ['LastScan', 1_700_000_000_000],
    ...Object.entries(overrides),
  ])

const access_point = (overrides = {}) =>
  new Map([
    ['Ssid', bytes('Home')],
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

const address = (value = '192.168.1.42', prefix = 24) =>
  new Map([
    ['AddressData', [new Map([['address', variant('s', value)], ['prefix', variant('u', prefix)]])]],
  ])

const raw_profile = (name, ssid, key_mgmt = 'wpa-psk', autoconnect = true) =>
  new Map([
    [
      'connection',
      section_of([
        ['id', name],
        ['uuid', `uuid-${name.toLowerCase()}`],
        ['type', '802-11-wireless'],
        ['autoconnect', autoconnect, 'b'],
      ]),
    ],
    ['802-11-wireless', ssid_setting(ssid)],
    ['802-11-wireless-security', section_of([['key-mgmt', key_mgmt]])],
  ])

const fake_bus = ({ properties, settings = new Map(), calls = [], handlers = [] }) => ({
  calls,
  handlers,
  connected: true,
  async get_all_properties(options) {
    calls.push({ kind: 'get_all', ...options })
    const value = properties.get(`${options.path}|${options.interface}`) ?? properties.get(options.path)
    return value === undefined ? new Error(`missing ${options.path}`) : value
  },
  async call(request) {
    calls.push({ kind: 'call', ...request })
    if (request.member === 'ListConnections') return [[...settings.keys()]]
    if (request.member === 'GetSettings') return [settings.get(request.path)]
    return new Error(`unexpected ${request.member}`)
  },
  on(rule, handler) {
    handlers.push({ rule, handler })
    calls.push({ kind: 'on', rule })
    return () => {}
  },
})

const wifi_fixture = () =>
  fake_bus({
    properties: new Map([
      [NM, manager()],
      [device(1), wifi_device()],
      [`${device(1)}|${WIRELESS}`, wireless()],
      [ip4(1), address()],
      [ap(1), access_point()],
      [ap(2), access_point({ Ssid: bytes('Neighbour'), Strength: 40, Frequency: 2437 })],
      [active(1), active_connection()],
    ]),
    settings: new Map([[profile(1), raw_profile('Home', 'Home')]]),
  })

const rows = (model) => model.sections.flatMap((entry) => entry.items)
const by_action = (model, action) => rows(model).find((entry) => entry.action === action)

const ipv6_address = (value) =>
  new Map([['AddressData', [new Map([['address', variant('s', value)], ['prefix', variant('u', 64)]])]]])

const dual_fixture = () =>
  fake_bus({
    properties: new Map([
      [NM, manager()],
      [device(1), wifi_device({ Ip6Config: ip6(1) })],
      [`${device(1)}|${WIRELESS}`, wireless()],
      [ip4(1), address()],
      [ip6(1), ipv6_address('2a02:1234:5678::42')],
      [ap(1), access_point()],
      [ap(2), access_point({ Ssid: bytes('Neighbour'), Strength: 40, Frequency: 2437 })],
      [active(1), active_connection({ Ip6Config: ip6(1) })],
    ]),
    settings: new Map([[profile(1), raw_profile('Home', 'Home')]]),
  })

export {
  access_point,
  active,
  active_connection,
  address,
  ap,
  by_action,
  bytes,
  device,
  dual_fixture,
  fake_bus,
  ip4,
  ip6,
  ipv6_address,
  manager,
  NM,
  profile,
  raw_profile,
  rows,
  section_of,
  SETTINGS,
  ssid_setting,
  variant,
  wifi_device,
  wifi_fixture,
  wired_device,
  WIRELESS,
  wireless,
}
