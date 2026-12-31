// net desktop scenarios — wired-only machines, radio-off desktops, VPN profiles
// and live D-Bus updates over fixtures shaped like the real NetworkManager objects.

import { assert, test } from 'test:runner'
import { create_net } from '../src/tray/net/index.js'
import { create_registry } from '../src/tray/registry.js'
import { read_snapshot } from '../src/tray/net/read.js'
import { connect } from '../src/dbus/bus.js'
import { build_message, parse_message } from '../src/dbus/message.js'
import { join, sleep } from './dbus-bus-helpers.js'
import {
  access_point,
  active,
  active_connection,
  address,
  ap,
  by_action,
  calls,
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
  rows,
  section,
  variant,
  wifi_device,
  wifi_fixture,
  wired_device,
  WIRELESS,
  wireless,
} from './tray-net-actions-helpers.js'

const PROPS = 'org.freedesktop.DBus.Properties'
const wired_profile = (name, uuid) =>
  new Map([
    ['connection', section([['id', name], ['uuid', uuid], ['type', '802-3-ethernet']])],
    ['802-3-ethernet', new Map()],
  ])
const vpn_profile = (name, uuid) =>
  new Map([['connection', section([['id', name], ['uuid', uuid], ['type', 'vpn']])]])
const wired_only_fixture = ({ connected = true } = {}) =>
  fake_bus({
    properties: new Map([
      [
        nm,
        manager({
          Devices: [device(1)],
          ActiveConnections: connected ? [active(1)] : [],
          PrimaryConnection: connected ? active(1) : '/',
          WirelessEnabled: false,
        }),
      ],
      [
        device(1),
        wired_device({
          Interface: 'eno1',
          State: connected ? 100 : 30,
          ActiveConnection: connected ? active(1) : '/',
          Ip4Config: connected ? ip4(1) : '/',
          InterfaceFlags: connected ? 0x10000 : 0,
        }),
      ],
      [ip4(1), address()],
      ...(connected
        ? [[active(1), active_connection({ Type: '802-3-ethernet', Id: 'LAN', Uuid: 'uuid-lan' })]]
        : []),
    ]),
    settings: new Map([[profile(1), wired_profile('LAN', 'uuid-lan')]]),
  })

const radio_fixture = ({ wwan = true, wifi_enabled = false, wwan_enabled = false } = {}) => {
  const devices = [device(1), ...(wwan ? [device(2)] : [])]
  const properties = new Map([
    [
      nm,
      manager({
        Devices: devices,
        ActiveConnections: [],
        PrimaryConnection: '/',
        WirelessEnabled: wifi_enabled,
        WirelessHardwareEnabled: true,
        WwanEnabled: wwan_enabled,
        WwanHardwareEnabled: true,
      }),
    ],
    [device(1), wifi_device({ State: 30, ActiveConnection: '/', Ip4Config: '/' })],
    [`${device(1)}|${WIRELESS}`, wireless([])],
    ...(wwan ? [[device(2), modem_device()]] : []),
  ])
  return fake_bus({ properties, settings: new Map() })
}

const vpn_fixture = () =>
  fake_bus({
    properties: new Map([
      [nm, manager({ ActiveConnections: [active(1), active(2)], PrimaryConnection: active(1) })],
      [device(1), wifi_device()],
      [`${device(1)}|${WIRELESS}`, wireless([ap(1)])],
      [ip4(1), address()],
      [ap(1), access_point('Home')],
      [active(1), active_connection()],
      [
        active(2),
        active_connection({
          Connection: profile(2),
          Id: 'Work',
          Uuid: 'uuid-work',
          Type: 'vpn',
          Devices: [],
          Vpn: true,
        }),
      ],
    ]),
    settings: new Map([
      [profile(1), home_profile()],
      [profile(2), vpn_profile('Work', 'uuid-work')],
      [profile(3), vpn_profile('Home VPN', 'uuid-home-vpn')],
    ]),
  })

const refresh = async (bus, options = {}) => {
  const provider = create_net({ bus, ...options })
  await provider.refresh(0)
  return provider
}

await test('a wired-only desktop shows the wired link and no Wi-Fi or airplane controls', async () => {
  const provider = await refresh(wired_only_fixture())
  const element = provider.element()
  assert.equal(element.text, '󰈀')
  assert.equal(element.tone, 'good')
  assert.equal(element.title, 'Wired · LAN · 192.168.1.42')
  const model = provider.menu()
  assert.equal(model.subtitle, 'connected')
  assert.equal(by_action(model, 'wifi:on'), undefined)
  assert.equal(by_action(model, 'wifi:off'), undefined)
  assert.equal(by_action(model, 'net:airplane:on'), undefined)
  assert.equal(by_action(model, 'net:airplane:off'), undefined)
  const wired = model.sections.find((entry) => entry.title === 'Wired')
  assert.equal(wired.items[0].action, 'wired:disconnect')
  assert.equal(wired.items[0].label, 'LAN')
  assert.equal(wired.items[0].detail, '192.168.1.42')
  assert.equal(rows(model).some((entry) => entry.label === 'Wi-Fi is off'), false)
})

await test('a wired-only desktop with no cable offers a wired connect row and no Wi-Fi subtitle', async () => {
  const provider = await refresh(wired_only_fixture({ connected: false }))
  assert.equal(provider.element().text, '󰖪')
  assert.equal(provider.element().tone, 'warn')
  assert.equal(provider.element().title, 'No connection')
  const model = provider.menu()
  assert.equal(model.subtitle, 'not connected')
  const wired = model.sections.find((entry) => entry.title === 'Wired')
  assert.equal(wired.items[0].action, 'wired:connect')
  assert.equal(wired.items[0].detail, 'No cable')
  assert.equal(by_action(model, 'wifi:on'), undefined)
})

await test('a Wi-Fi desktop with the radio off keeps the toggle and drops the dead hint row', async () => {
  const provider = await refresh(radio_fixture({ wwan: false, wifi_enabled: false }))
  const model = provider.menu()
  assert.equal(model.subtitle, 'Wi-Fi off')
  const toggle = by_action(model, 'wifi:on')
  assert.equal(toggle.checked, false)
  assert.equal(toggle.kind, 'toggle')
  assert.equal(by_action(model, 'wifi:off'), undefined)
  assert.equal(by_action(model, 'net:expand:networks'), undefined)
  assert.equal(rows(model).some((entry) => entry.label === 'Wi-Fi is off'), false)
  assert.equal(by_action(model, 'net:airplane:on'), undefined, 'no airplane row without a modem')
})

await test('airplane mode is offered and engaged only with mobile broadband hardware', async () => {
  const disabled = await refresh(radio_fixture({ wifi_enabled: false, wwan_enabled: false }))
  assert.equal(by_action(disabled.menu(), 'net:airplane:off').checked, true)
  const wifi_on = await refresh(radio_fixture({ wifi_enabled: true, wwan: false }))
  assert.equal(by_action(wifi_on.menu(), 'net:airplane:on'), undefined)
  const partial = await refresh(radio_fixture({ wifi_enabled: true, wwan_enabled: false }))
  assert.equal(by_action(partial.menu(), 'net:airplane:on').checked, false)
  assert.equal(partial.menu().subtitle, 'not connected')
})

await test('VPN profiles are listed, connected and disconnected as real NetworkManager calls', async () => {
  const bus = vpn_fixture()
  const snapshot = await read_snapshot(bus)
  assert.equal(snapshot.active_connections[1].vpn, true)
  assert.equal(snapshot.profiles.filter((entry) => entry.is_vpn).length, 2)
  const provider = await refresh(bus)
  assert.equal(provider.element().text, '󰤢 󰦝')
  assert.equal(provider.element().tone, 'accent')
  assert.ok(provider.element().title.endsWith('VPN Work'))
  const vpn = provider.menu().sections.find((entry) => entry.title === 'VPN')
  assert.equal(vpn.items[0].action, 'vpn:disconnect:uuid-work')
  assert.equal(vpn.items[0].label, 'Work')
  assert.equal(vpn.items[0].checked, true)
  assert.equal(vpn.items[1].action, 'vpn:connect:uuid-home-vpn')
  assert.equal(vpn.items[1].label, 'Home VPN')
  bus.calls.length = 0
  await provider.act('vpn:disconnect:uuid-work')
  assert.deepEqual(calls(bus, 'DeactivateConnection')[0].body, [active(2)])
  await provider.act('vpn:connect:uuid-home-vpn')
  const activate = calls(bus, 'ActivateConnection')[0]
  assert.deepEqual(activate.body, [profile(3), device(1), '/'])
})

await test('NameOwnerChanged clears the view when NetworkManager stops and reloads when it returns', async () => {
  const bus = wifi_fixture()
  const provider = await refresh(bus, { debounce_ms: 5 })
  const owner = bus.handlers.find((entry) => entry.rule.member === 'NameOwnerChanged').handler
  bus.calls.length = 0
  owner({ body: [NM, ':1.5', ''] })
  assert.equal(provider.element().tone, 'dim')
  assert.equal(provider.menu().subtitle, 'service unavailable')
  assert.ok(rows(provider.menu()).some((entry) => entry.label.includes('not running')))
  owner({ body: [NM, '', ':1.6'] })
  await sleep(25)
  assert.ok(calls(bus, 'ListConnections').length >= 1)
  assert.equal(provider.element().tone, 'good')
})

await test('signal-driven menu changes notify the registry without a full reload', async () => {
  const bus = wifi_fixture()
  const provider = create_net({ bus, debounce_ms: 5 })
  const registry = create_registry([provider])
  const changed = []
  registry.on_change((id) => changed.push(id))
  await registry.poll(0)
  changed.length = 0
  bus.calls.length = 0
  const manager_rule = bus.handlers.find((entry) => entry.rule.path === nm).handler
  manager_rule({
    path: nm,
    body: [NM, new Map([['WirelessEnabled', variant('b', false)]]), []],
  })
  await registry.poll(1000)
  assert.deepEqual(changed, ['net'], 'the menu change is announced even with the same element')
  assert.equal(by_action(provider.menu(), 'wifi:on').checked, false)
  assert.equal(calls(bus, 'ListConnections').length, 0, 'incremental updates do not refetch profiles')
})

await test('bursty concurrent calls keep every reply and never overlap socket reads', async () => {
  const inbox = []
  const waiters = []
  let active_reads = 0
  let overlaps = 0
  let closed = false
  const wake = () => {
    for (const notify of waiters.splice(0)) notify()
  }
  const enqueue = (bytes, delay) => setTimeout(() => {
    inbox.push(bytes)
    wake()
  }, delay)
  const link = {
    get closed() {
      return closed
    },
    async send(bytes) {
      const message = parse_message(bytes)
      if (message instanceof Error || message.type !== 'method_call') return undefined
      if (message.fields.member === 'Hello') {
        const reply = build_message({
          type: 'method_return',
          serial: 1000,
          replySerial: message.serial,
          signature: 's',
          body: [':1.9'],
        })
        enqueue(reply, 0)
        return undefined
      }
      if (message.fields.member === 'AddMatch') return undefined
      const value = message.body[0]
      const reply = build_message({
        type: 'method_return',
        serial: 2000 + message.serial,
        replySerial: message.serial,
        signature: 'u',
        body: [value],
      })
      enqueue(reply, 2)
      return undefined
    },
    async pump_readable() {
      active_reads += 1
      if (active_reads > 1) overlaps += 1
      await sleep(1)
      active_reads -= 1
      return inbox.length > 0
    },
    wait_readable(timeout) {
      if (inbox.length > 0 || closed) return Promise.resolve(true)
      if (!(Number(timeout) > 0)) return Promise.resolve(false)
      return new Promise((resolve) => {
        let settled = false
        let timer = null
        const finish = (value) => {
          if (settled) return
          settled = true
          if (timer !== null) clearTimeout(timer)
          const index = waiters.indexOf(notify)
          if (index >= 0) waiters.splice(index, 1)
          resolve(value)
        }
        const notify = () => finish(true)
        waiters.push(notify)
        timer = setTimeout(() => finish(inbox.length > 0 || closed), Math.max(0, Number(timeout)))
      })
    },
    take() {
      return inbox.length === 0 ? new Uint8Array(0) : join(inbox.splice(0))
    },
    unread(bytes) {
      if (bytes.length > 0) inbox.unshift(bytes)
    },
    async close() {
      closed = true
      wake()
    },
  }
  const bus = await connect({ transport: link })
  assert.ok(!(bus instanceof Error), bus?.message)
  const echo = (value) =>
    bus.call({
      destination: 'org.example',
      path: '/x',
      interface: 'a.b',
      member: 'Echo',
      signature: 'u',
      body: [value],
    })
  const first = await Promise.all(Array.from({ length: 40 }, (_, index) => echo(index)))
  assert.deepEqual(first, Array.from({ length: 40 }, (_, index) => [index]))
  const second = await Promise.all(Array.from({ length: 20 }, (_, index) => echo(index + 100)))
  assert.deepEqual(second, Array.from({ length: 20 }, (_, index) => [index + 100]))
  assert.equal(overlaps, 0, 'only one pump reads the socket at a time')
  await bus.close()
})
