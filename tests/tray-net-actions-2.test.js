// net actions — every intent becomes an exact NetworkManager method call.
// The fake bus records calls and returns property maps; no daemon is involved.

import { assert, test } from 'test:runner'
import {
  active,
  address,
  by_action,
  calls,
  device,
  manager,
  profile,
  provider_of,
  rows,
  wifi_fixture,
  wired_fixture,
} from './tray-net-actions-helpers.js'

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
  const bus = wifi_fixture({ modem: true, manager: { WwanEnabled: true } })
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
