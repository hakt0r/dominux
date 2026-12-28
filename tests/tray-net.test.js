// net — the NetworkManager provider over a fake D-Bus. No daemon, no shell:
// every fixture is a property map the way `GetAll` and `GetSettings` deliver it.

import { assert, test } from 'test:runner'
import { create_net } from '../src/tray/net/index.js'
import { access_point_of, active_connection_of, parse_profile, read_snapshot } from '../src/tray/net/read.js'
import { decode_ssid, security_of } from '../src/tray/net/security.js'
import { build_wifi_settings, build_wired_settings, patch_autoconnect } from '../src/tray/net/settings.js'
import { visible_access_points } from '../src/tray/net/status.js'
import { active_state_name, band_of, device_state_name, type_name } from '../src/tray/net/types.js'
import {
  access_point,
  active,
  active_connection,
  address,
  ap,
  by_action,
  bytes,
  device,
  ip4,
  profile,
  raw_profile,
  rows,
  variant,
  wifi_fixture,
  wireless,
} from './tray-net-helpers.js'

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
