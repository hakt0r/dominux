// net — the NetworkManager provider over a fake D-Bus. No daemon, no shell:
// every fixture is a property map the way `GetAll` and `GetSettings` deliver it.

import { assert, test } from 'test:runner'
import { create_net } from '../src/tray/net/index.js'
import { read_snapshot } from '../src/tray/net/read.js'
import { describe, element_of } from '../src/tray/net/status.js'
import {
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
  manager,
  NM,
  profile,
  raw_profile,
  rows,
  wifi_device,
  wifi_fixture,
  wired_device,
  WIRELESS,
  wireless,
} from './tray-net-helpers.js'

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

await test('details report status, address, security, band and signal', async () => {
  const provider = create_net({ bus: wifi_fixture() })
  await provider.refresh(0)
  await provider.act('net:details:Home')
  const model = provider.menu()
  assert.equal(model.subtitle, 'Details')
  const detail = rows(model)
  assert.equal(detail.find((entry) => entry.label === 'Status').trailing, 'Connected')
  assert.equal(detail.find((entry) => entry.label === 'IP address').detail, '192.168.1.42')
  assert.equal(detail.find((entry) => entry.label === 'Security').trailing, 'WPA2')
  assert.equal(detail.find((entry) => entry.label === 'Band').trailing, '5 GHz')
  assert.equal(detail.find((entry) => entry.kind === 'meter').value, 0.72)
  assert.ok(by_action(model, 'nav:back'))
})

await test('long network names widen the menu within its cap and stay readable', async () => {
  const name = 'The Very Long Coffee Shop Guest Network Name'
  const bus = fake_bus({
    properties: new Map([
      [NM, manager()],
      [device(1), wifi_device()],
      [`${device(1)}|${WIRELESS}`, wireless()],
      [ip4(1), address()],
      [ap(1), access_point({ Ssid: bytes(name) })],
      [ap(2), access_point({ Ssid: bytes('Neighbour'), Strength: 40, Frequency: 2437 })],
      [active(1), active_connection({ Id: name })],
    ]),
  })
  const provider = create_net({ bus })
  await provider.refresh(0)
  const model = provider.menu()
  const row = rows(model).find((entry) => entry.kind === 'label' && entry.label === name)
  assert.ok(row !== undefined)
  assert.ok(model.width > 340, `menu widens for long names, got ${model.width}`)
  assert.ok(model.width <= 420, `menu stays within the width cap, got ${model.width}`)
  await provider.act('net:details:' + name)
  assert.ok(rows(provider.menu()).some((entry) => entry.label === 'IP address'))
})

await test('an empty scan list explains itself and still offers a rescan', async () => {
  const bus = fake_bus({
    properties: new Map([
      [NM, manager({ ActiveConnections: [], PrimaryConnection: '/', WirelessEnabled: true })],
      [device(1), wifi_device({ State: 30, ActiveConnection: '/', Ip4Config: '/' })],
      [`${device(1)}|${WIRELESS}`, wireless({ AccessPoints: [], ActiveAccessPoint: '/' })],
    ]),
  })
  const provider = create_net({ bus })
  await provider.refresh(0)
  assert.ok(by_action(provider.menu(), 'net:expand:networks'))
  await provider.act('net:expand:networks')
  const model = provider.menu()
  assert.ok(rows(model).some((entry) => entry.kind === 'label' && entry.label === 'No networks found'))
  assert.ok(by_action(model, 'wifi:rescan'))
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
