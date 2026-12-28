// net actions — every intent becomes an exact NetworkManager method call.
// The fake bus records calls and returns property maps; no daemon is involved.

import { assert, test } from 'test:runner'
import {
  active,
  ap,
  bytes,
  calls,
  dbus_error,
  device,
  NM,
  NM_PATH,
  profile,
  provider_of,
  rows,
  SETTINGS_CONN,
  wifi_fixture,
  WIRELESS,
  wireless,
} from './tray-net-actions-helpers.js'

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
