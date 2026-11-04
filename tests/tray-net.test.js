// net — the NetworkManager provider over a fake D-Bus. No daemon, no shell:
// every fixture is a property map the way `GetAll` and `GetSettings` deliver it.

import { test, assert } from 'test:runner'
import { create_net } from '../src/tray/net/index.js'
import { access_point_of, active_connection_of, parse_profile, read_snapshot } from '../src/tray/net/read.js'
import { decode_ssid, security_of } from '../src/tray/net/security.js'
import { build_wifi_settings, build_wired_settings, patch_autoconnect } from '../src/tray/net/settings.js'
import { describe, element_of, visible_access_points } from '../src/tray/net/status.js'
import { active_state_name, band_of, device_state_name, type_name } from '../src/tray/net/types.js'

const NM = '/org/freedesktop/NetworkManager'
const SETTINGS = `${NM}/Settings`
const device = (n) => `${NM}/Devices/${n}`
const ap = (n) => `${NM}/AccessPoints/${n}`
const active = (n) => `${NM}/ActiveConnection/${n}`
const profile = (n) => `${NM}/Settings/${n}`
const ip4 = (n) => `${NM}/IP4Config/${n}`
const ip6 = (n) => `${NM}/IP6Config/${n}`
const WIRELESS = 'org.freedesktop.NetworkManager.Device.Wireless'

const bytes = (value) => new TextEncoder().encode(value)
const variant = (signature, value) => ({ signature, value })
const section_of = (values) =>
  new Map(values.map(([key, value, signature = 's']) => [key, variant(signature, value)]))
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
    ['connection', section_of([
      ['id', name],
      ['uuid', `uuid-${name.toLowerCase()}`],
      ['type', '802-11-wireless'],
      ['autoconnect', autoconnect, 'b'],
    ])],
    ['802-11-wireless', ssid_setting(ssid)],
    ['802-11-wireless-security', section_of([['key-mgmt', key_mgmt]])],
  ])

const fake_bus = ({ properties, settings = new Map(), calls = [] }) => ({
  calls,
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

await test('SSIDs decode from bytes and security comes from the real AP flags', () => {
  assert.equal(decode_ssid(bytes('Café')), 'Café')
  assert.equal(decode_ssid('string'), 'string')
  assert.equal(decode_ssid(null), '')
  assert.equal(security_of(0, 0, 0).label, 'open')
  assert.equal(security_of(1, 0, 0).label, 'WEP')
  assert.equal(security_of(0, 0x100, 0).label, 'WPA')
  assert.equal(security_of(0, 0, 0x100).label, 'WPA2')
  assert.equal(security_of(0, 0, 0x400).label, 'WPA3')
  assert.equal(security_of(0, 0, 0x500).label, 'WPA2/WPA3')
  assert.equal(security_of(0, 0, 0x200).label, 'WPA2-Enterprise')
  assert.equal(security_of(0, 0, 0x2000).label, 'WPA3-Enterprise')
  assert.equal(security_of(0, 0, 0x800).label, 'OWE')
})

await test('type, state and band maps name the wire values', () => {
  assert.equal(type_name(2), 'wifi')
  assert.equal(type_name(1), 'ethernet')
  assert.equal(device_state_name(100), 'connected')
  assert.equal(active_state_name(1), 'activating')
  assert.equal(band_of(2437), '2.4 GHz')
  assert.equal(band_of(5180), '5 GHz')
  assert.equal(band_of(6135), '6 GHz')
  assert.equal(band_of(0), '')
})

await test('access points are built from flags and the active path', () => {
  const point = access_point_of(ap(1), device(1), access_point(), true)
  assert.equal(point.ssid, 'Home')
  assert.equal(point.strength, 72)
  assert.equal(point.band, '5 GHz')
  assert.equal(point.security, 'WPA2')
  assert.equal(point.security_kind, 'wpa2')
  assert.equal(point.key_mgmt, 'wpa-psk')
  assert.equal(point.active, true)
})

await test('active connections carry state, devices and the IP config path', () => {
  const connection = active_connection_of(active(1), active_connection())
  assert.equal(connection.id, 'Home')
  assert.equal(connection.uuid, 'uuid-home')
  assert.equal(connection.state_name, 'activated')
  assert.deepEqual(connection.devices, [device(1)])
  assert.equal(connection.ip4_config, ip4(1))
})

await test('a snapshot walks devices, APs, active connections and profiles', async () => {
  const snapshot = await read_snapshot(wifi_fixture())
  assert.equal(snapshot.available, true)
  assert.equal(snapshot.wireless_enabled, true)
  assert.equal(snapshot.devices.length, 1)
  assert.equal(snapshot.devices[0].interface, 'wlan0')
  assert.equal(snapshot.devices[0].ip, '192.168.1.42')
  assert.equal(snapshot.access_points.length, 2)
  assert.equal(snapshot.active_connections[0].ip, '192.168.1.42')
  assert.equal(snapshot.primary_connection, active(1))
  assert.equal(snapshot.profiles.length, 1)
  assert.equal(snapshot.profiles[0].ssid, 'Home')
  assert.equal(snapshot.profiles[0].key_mgmt, 'wpa-psk')
})

await test('the legacy Addresses tuple decodes in dotted order', async () => {
  const bus = wifi_fixture()
  bus.get_all_properties = async (options) =>
    options.path === ip4(1)
      ? new Map([['Addresses', [[0x0100007f, 24, 0]]]])
      : wifi_fixture().get_all_properties(options)
  const snapshot = await read_snapshot(bus)
  assert.equal(snapshot.devices[0].ip, '127.0.0.1')
})

await test('profiles unwrap variant settings and map SSIDs', () => {
  const parsed = parse_profile(profile(1), raw_profile('Home', 'Home', 'sae', false))
  assert.equal(parsed.name, 'Home')
  assert.equal(parsed.uuid, 'uuid-home')
  assert.equal(parsed.ssid, 'Home')
  assert.equal(parsed.key_mgmt, 'sae')
  assert.equal(parsed.autoconnect, false)
  assert.equal(parsed.is_wifi, true)
})

await test('settings builders emit complete variant dictionaries', () => {
  const wifi = build_wifi_settings({
    ssid: bytes('Home'),
    name: 'Home',
    uuid: 'uuid-home',
    security: 'wpa2',
    psk: 'secret',
  })
  assert.equal(wifi.get('connection').get('type').value, '802-11-wireless')
  assert.equal(wifi.get('connection').get('uuid').value, 'uuid-home')
  assert.equal(wifi.get('802-11-wireless').get('ssid').signature, 'ay')
  assert.equal(wifi.get('802-11-wireless-security').get('key-mgmt').value, 'wpa-psk')
  assert.equal(wifi.get('802-11-wireless-security').get('psk').value, 'secret')
  assert.equal(wifi.get('ipv4').get('method').value, 'auto')

  const sae = build_wifi_settings({ ssid: bytes('Home'), name: 'Home', uuid: 'u', security: 'wpa3', psk: 'secret' })
  assert.equal(sae.get('802-11-wireless-security').get('key-mgmt').value, 'sae')
  assert.equal(sae.get('802-11-wireless-security').get('pmf').value, 'required')

  const wired = build_wired_settings({ id: 'Wired', uuid: 'u' })
  assert.equal(wired.get('connection').get('type').value, '802-3-ethernet')

  const patched = patch_autoconnect(wifi, false)
  assert.equal(patched.get('connection').get('autoconnect').value, false)
  assert.equal(wifi.get('connection').get('autoconnect').value, true)
})

await test('visible access points collapse duplicate SSIDs to the strongest or active', () => {
  const state = {
    access_points: [
      { ssid: 'Home', strength: 50, active: false },
      { ssid: 'Home', strength: 70, active: true },
      { ssid: 'Cafe', strength: 30, active: false },
      { ssid: '', strength: 90, active: false },
    ],
  }
  const visible = visible_access_points(state)
  assert.equal(visible.length, 2)
  assert.equal(visible.find((entry) => entry.ssid === 'Home').strength, 70)
})

await test('a connected Wi-Fi network renders the bar element and the full menu', async () => {
  const provider = create_net({ bus: wifi_fixture() })
  await provider.refresh(0)

  const element = provider.element()
  assert.equal(element.text, '󰤢')
  assert.equal(element.tone, 'good')
  assert.equal(element.level, 0.72)
  assert.equal(element.title, 'Wi-Fi · Home · 72% · 192.168.1.42')

  const model = provider.menu()
  assert.equal(model.title, 'Network')
  assert.equal(model.icon, '󰖩')
  assert.equal(model.footer, 'NetworkManager')
  assert.equal(model.subtitle, 'connected')
  assert.equal(model.subtitle.includes('Home'), false, 'the SSID is not repeated in the subtitle')
  assert.equal(model.subtitle.includes('192.168.1.42'), false, 'the address is not repeated in the subtitle')

  assert.equal(by_action(model, 'wifi:connect:Home'), undefined, 'the AP list is collapsed by default')
  assert.ok(by_action(model, 'net:expand:networks'))
  assert.equal(by_action(model, 'wifi:off').checked, true)
  assert.ok(rows(model).length <= 5, `collapsed menu stays short, got ${rows(model).length}`)

  await provider.act('net:expand:networks')
  const expanded = provider.menu()
  const home = by_action(expanded, 'wifi:connect:Home')
  assert.equal(home.kind, 'radio')
  assert.equal(home.checked, true)
  assert.equal(home.detail, 'WPA2 · 5 GHz')
  assert.equal(home.trailing, '72%')
  assert.equal(by_action(expanded, 'wifi:connect:Neighbour').checked, false)
  assert.equal(by_action(expanded, 'wifi:rescan').action, 'wifi:rescan')
  assert.equal(by_action(expanded, 'wifi:disconnect').action, 'wifi:disconnect')
  assert.equal(rows(expanded).find((entry) => entry.kind === 'meter').value, 0.72)

  await provider.act('net:expand:saved')
  const saved = provider.menu().sections.find((entry) => entry.title === 'Saved networks')
  assert.ok(saved.items.some((entry) => entry.action === 'wifi:profile:uuid-home'))
})

await test('an active VPN appends the tunnel glyph and makes the element accent', async () => {
  const bus = fake_bus({
    properties: new Map([
      [NM, manager({ ActiveConnections: [active(1), active(2)], PrimaryConnection: active(1) })],
      [device(1), wifi_device()],
      [`${device(1)}|${WIRELESS}`, wireless()],
      [ip4(1), address()],
      [ap(1), access_point()],
      [ap(2), access_point({ Ssid: bytes('Neighbour'), Strength: 40, Frequency: 2437 })],
      [active(1), active_connection()],
      [active(2), active_connection({ Connection: profile(2), Id: 'Work', Uuid: 'uuid-vpn', Type: 'vpn' })],
    ]),
    settings: new Map([[profile(1), raw_profile('Home', 'Home')]]),
  })
  const provider = create_net({ bus })
  await provider.refresh(0)

  const element = provider.element()
  assert.equal(element.text, '󰤢 󰦝')
  assert.equal(element.tone, 'accent')
  assert.equal(element.level, 0.72)
  assert.equal(element.title, 'Wi-Fi · Home · 72% · 192.168.1.42 · VPN Work')
})

await test('access points sort active, then known, then strongest', async () => {
  const bus = wifi_fixture()
  const model = create_net({ bus })
  await model.refresh(0)
  await model.act('net:expand:networks')
  const actions = rows(model.menu())
    .filter((entry) => entry.action.startsWith('wifi:connect:'))
    .map((entry) => entry.action)
  assert.deepEqual(actions, ['wifi:connect:Home', 'wifi:connect:Neighbour'])
})

await test('a connected wired device renders eth and a wired section', async () => {
  const bus = fake_bus({
    properties: new Map([
      [
        NM,
        manager({
          Devices: [device(1)],
          ActiveConnections: [active(1)],
          PrimaryConnection: active(1),
          WirelessEnabled: false,
        }),
      ],
      [device(1), wired_device()],
      [ip4(1), address('10.0.0.5')],
      [active(1), active_connection({ Type: '802-3-ethernet', Id: 'Wired', Uuid: 'uuid-wired' })],
    ]),
  })
  const provider = create_net({ bus })
  await provider.refresh(0)

  assert.equal(provider.element().text, '󰈀')
  assert.equal(provider.element().tone, 'good')
  assert.equal(provider.element().level, 1)
  assert.equal(provider.menu().subtitle, 'connected')

  const wired = provider.menu().sections.find((entry) => entry.title === 'Wired')
  const row = wired.items[0]
  assert.equal(row.action, 'wired:disconnect')
  assert.equal(row.label, 'Wired')
  assert.equal(row.detail, '10.0.0.5', 'the row carries the address, not link type and state noise')
  assert.equal(row.trailing, '')
})

await test('a missing NetworkManager degrades to a dim element and one explanation', async () => {
  const bus = fake_bus({ properties: new Map() })
  const provider = create_net({ bus })
  await provider.refresh(0)

  assert.equal(provider.element().text, '󰖪')
  assert.equal(provider.element().tone, 'dim')
  assert.equal(provider.element().level, 0)
  const model = provider.menu()
  assert.equal(model.sections.length, 1)
  const label = rows(model).find((entry) => entry.kind === 'label')
  assert.equal(label.tone, 'bad')
  assert.ok(label.label.includes('not running'))
})

await test('an available backend with no uplink warns and keeps the Wi-Fi toggle', async () => {
  const bus = fake_bus({
    properties: new Map([
      [NM, manager({ Devices: [device(1)], ActiveConnections: [], PrimaryConnection: '/', WirelessEnabled: false })],
      [device(1), wifi_device({ State: 30, ActiveConnection: '/', Ip4Config: '/' })],
      [device(1), wifi_device({ State: 30, ActiveConnection: '/', Ip4Config: '/' })],
    ]),
  })
  const provider = create_net({ bus })
  await provider.refresh(0)

  assert.equal(provider.element().text, '󰖪')
  assert.equal(provider.element().tone, 'warn')
  assert.equal(provider.element().level, 0)
  assert.equal(by_action(provider.menu(), 'wifi:on').checked, false)
  assert.equal(by_action(provider.menu(), 'wifi:on').action, 'wifi:on')
})

await test('describe and element_of stay honest when the daemon is gone', () => {
  const state = {
    available: false,
    error: 'service unknown',
    devices: [],
    access_points: [],
    active_connections: [],
    profiles: [],
    primary_connection: null,
  }
  assert.equal(describe(state), 'service unknown')
  assert.equal(element_of(state).tone, 'dim')
  assert.equal(element_of(state).level, 0)
})

await test('create_net keeps the tray contract and never reconciles faster than 30 s', () => {
  const provider = create_net({ bus: wifi_fixture(), interval: 1000 })
  assert.equal(provider.id, 'net')
  assert.equal(provider.title, 'Network')
  assert.equal(provider.icon, '󰖩')
  assert.equal(provider.interval, 30000)
})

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

await test('IPv4 and IPv6 are read from IP4Config and IP6Config', async () => {
  const snapshot = await read_snapshot(dual_fixture())
  assert.equal(snapshot.devices[0].ip4, '192.168.1.42/24')
  assert.equal(snapshot.devices[0].ip6, '2a02:1234:5678::42/64')
  assert.equal(snapshot.devices[0].ip, '192.168.1.42 · 2a02:1234:5678::42')

  const provider = create_net({ bus: dual_fixture() })
  await provider.refresh(0)
  const row = rows(provider.menu()).find((entry) => entry.kind === 'label' && entry.label === 'Home')
  assert.equal(row.detail, '192.168.1.42 · 2a02:1234:5678::42')
})

await test('the context menu owns per-network actions and adds at most five rows', async () => {
  const provider = create_net({ bus: wifi_fixture() })
  await provider.refresh(0)
  const collapsed = rows(provider.menu())
  assert.equal(collapsed.length, 5)
  assert.equal(collapsed.some((entry) => entry.action.startsWith('wifi:connect:')), false)

  await provider.act('net:context:Home')
  const model = provider.menu()
  assert.ok(by_action(model, 'wifi:disconnect'))
  assert.ok(by_action(model, 'wifi:profile:uuid-home'))
  assert.ok(by_action(model, 'wifi:edit:uuid-home'))
  assert.ok(by_action(model, 'wifi:autoconnect:uuid-home:off'))
  assert.ok(by_action(model, 'wifi:forget:uuid-home'))
  assert.ok(by_action(model, 'nav:back'))
  assert.equal(by_action(model, 'net:expand:networks'), undefined, 'the context replaces the collapsed lists')
  assert.ok(rows(model).length - collapsed.length <= 5, `context adds ${rows(model).length - collapsed.length} rows`)
})

await test('a context menu exists for an unsaved neighbour too', async () => {
  const provider = create_net({ bus: wifi_fixture() })
  await provider.refresh(0)
  await provider.act('net:context:Neighbour')
  const model = provider.menu()
  assert.ok(by_action(model, 'wifi:connect:Neighbour'))
  assert.equal(by_action(model, 'wifi:edit:uuid-home'), undefined)
  assert.equal(by_action(model, 'net:details:Neighbour').action, 'net:details:Neighbour')

  await provider.act('net:details:Neighbour')
  assert.equal(provider.menu().subtitle, 'Details')
  assert.ok(by_action(provider.menu(), 'nav:back'))
})
