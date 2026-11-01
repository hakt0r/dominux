// net — the NetworkManager provider driven entirely through a fake nmcli.
// No system service runs here: every test feeds terse output in and asserts the
// parsed records, the bar element, the menu model and the exact argv issued.

import { test, assert } from 'test:runner'
import { create_net } from '../src/tray/net/index.js'
import { parse_address, parse_devices, parse_wifi, split_terse } from '../src/tray/net/parse.js'

const DEVICES_ARGV = ['nmcli', '-t', '-f', 'DEVICE,TYPE,STATE,CONNECTION', 'device', 'status']
const WIFI_ARGV = ['nmcli', '-t', '-f', 'IN-USE,SSID,SIGNAL,SECURITY,FREQ', 'device', 'wifi', 'list']
const IP_ARGV = (device) => ['nmcli', '-t', '-f', 'IP4.ADDRESS', 'device', 'show', device]

const k = (...argv) => argv.join('\u0000')
const reply = (stdout = '', code = 0, stderr = '') => ({ code, stdout, stderr })
const missing = reply('', 1, 'NetworkManager is not running')

const fake = (routes) => {
  const calls = []
  const runner = (argv) => {
    calls.push(argv)
    const route = routes[k(...argv)] ?? routes.all ?? missing
    const value = typeof route === 'function' ? route(argv) : route
    return Promise.resolve(value)
  }
  return { runner, calls }
}

const rows = (model) => model.sections.flatMap((entry) => entry.items)

const connected_wifi = () => ({
  [k(...DEVICES_ARGV)]: reply('wlan0:wifi:connected:Home\\:Net\n'),
  [k(...WIFI_ARGV)]: reply('*:Home\\:Net:72:WPA2:5180\n:Neighbour:40:WPA2:2437\n'),
  [k(...IP_ARGV('wlan0'))]: reply('IP4.ADDRESS[1]:192.168.1.42/24\n'),
})

const wired = () => ({
  [k(...DEVICES_ARGV)]: reply('eth0:ethernet:connected:Wired\n'),
  [k(...IP_ARGV('eth0'))]: reply('IP4.ADDRESS[1]:10.0.0.5/24\n'),
})

const open_wifi = () => ({
  [k(...DEVICES_ARGV)]: reply('wlan0:wifi:connected:Cafe\n'),
  [k(...WIFI_ARGV)]: reply('*:Cafe:30::2437\n'),
  [k(...IP_ARGV('wlan0'))]: reply(''),
})

const provider_of = async (routes) => {
  const { runner, calls } = fake(routes)
  const provider = create_net({ runner })
  await provider.refresh(0)
  return { provider, calls }
}

test('terse records survive escaped colons', () => {
  assert.deepEqual(split_terse('a:b\\:c:d'), ['a', 'b:c', 'd'])
  const [device] = parse_devices('wlan0:wifi:connected:Home\\:Net\n')
  assert.equal(device.device, 'wlan0')
  assert.equal(device.type, 'wifi')
  assert.equal(device.state, 'connected')
  assert.equal(device.connection, 'Home:Net')
  const points = parse_wifi('*:Home\\:Net:72:WPA2:5180\n:Neighbour:40:WPA2:2437\n')
  assert.equal(points.length, 2)
  assert.equal(points[0].ssid, 'Home:Net')
  assert.equal(points[0].in_use, true)
  assert.equal(points[0].signal, 72)
  assert.equal(points[0].band, '5 GHz')
  assert.equal(points[1].in_use, false)
  assert.equal(points[1].band, '2.4 GHz')
  assert.equal(parse_address('IP4.ADDRESS[1]:192.168.1.42/24\n'), '192.168.1.42')
})

test('malformed lines are dropped, never thrown', () => {
  assert.equal(parse_devices('wlan0:wifi:connected:Home\nthis-is-garbage\n:bad:\n:::\n').length, 1)
  assert.equal(parse_wifi(':only:three\n*::50:WPA2\n').length, 0)
  assert.equal(parse_address('garbage\nIP4.ADDRESS[1]:\n'), '')
})

test('connected wifi renders the signal and a full menu', async () => {
  const { provider } = await provider_of(connected_wifi())
  const element = provider.element()
  assert.equal(element.text, 'wifi 72')
  assert.equal(element.tone, 'good')
  assert.ok(element.title.includes('Home:Net'))

  const model = provider.menu()
  assert.equal(model.title, 'Network')
  assert.equal(model.icon, '󰖩')
  assert.ok(model.subtitle.includes('Wi-Fi'))
  assert.ok(model.subtitle.includes('Home:Net'))
  assert.ok(model.subtitle.includes('72%'))
  assert.ok(model.subtitle.includes('192.168.1.42'))

  const wifi = model.sections.find((entry) => entry.title === 'Wi-Fi')
  const active = wifi.items.find((entry) => entry.kind === 'radio' && entry.checked === true)
  assert.equal(active.action, 'wifi:Home:Net')
  assert.equal(active.label, 'Home:Net')
  assert.equal(active.detail, 'WPA2 · 5 GHz')
  assert.equal(active.trailing, '72%')
  assert.equal(wifi.items.filter((entry) => entry.kind === 'radio').length, 2)

  const toggle = wifi.items.find((entry) => entry.kind === 'toggle')
  assert.equal(toggle.action, 'radio:off')
  assert.equal(toggle.checked, true)
  assert.ok(wifi.items.some((entry) => entry.action === 'rescan'))
  assert.equal(wifi.items.find((entry) => entry.kind === 'meter').value, 0.72)
  assert.ok(wifi.items.some((entry) => entry.action === 'disconnect'))
})

test('wired devices render eth and a devices section', async () => {
  const { provider, calls } = await provider_of(wired())
  assert.equal(provider.element().text, 'eth')
  assert.equal(provider.element().tone, 'good')
  assert.ok(!calls.some((argv) => k(...argv) === k(...WIFI_ARGV)), 'wired-only refresh must not list wifi')

  const model = provider.menu()
  assert.ok(model.subtitle.includes('Wired'))
  assert.ok(model.subtitle.includes('10.0.0.5'))
  const devices = model.sections.find((entry) => entry.title === 'Devices')
  const row = devices.items.find((entry) => entry.action === 'device:eth0:down')
  assert.equal(row.label, 'Wired')
  assert.equal(row.detail, 'ethernet · connected')
  assert.equal(row.trailing, '10.0.0.5')
})

test('a missing NetworkManager degrades to a dim element and an explanation', async () => {
  const { provider } = await provider_of({ all: missing })
  const element = provider.element()
  assert.equal(element.text, 'net --')
  assert.equal(element.tone, 'dim')

  const model = provider.menu()
  const row = rows(model).find((entry) => entry.kind === 'label')
  assert.equal(row.tone, 'bad')
  assert.ok(row.label.includes('not running'))
  assert.equal(model.sections.length, 1)
})

test('an available backend with no uplink warns instead of throwing', async () => {
  const { provider } = await provider_of({ [k(...DEVICES_ARGV)]: reply('') })
  const element = provider.element()
  assert.equal(element.text, 'net --')
  assert.equal(element.tone, 'warn')
  const toggle = rows(provider.menu()).find((entry) => entry.kind === 'toggle')
  assert.equal(toggle.action, 'radio:on')
  assert.equal(toggle.checked, false)
})

test('radio and rescan actions issue exact argv', async () => {
  const { provider, calls } = await provider_of({
    ...connected_wifi(),
    [k('nmcli', 'radio', 'wifi', 'on')]: reply(''),
    [k('nmcli', 'radio', 'wifi', 'off')]: reply(''),
    [k('nmcli', 'device', 'wifi', 'rescan')]: reply(''),
  })
  calls.length = 0
  await provider.act('radio:on')
  assert.deepEqual(calls[0], ['nmcli', 'radio', 'wifi', 'on'])
  assert.ok(calls.some((argv) => k(...argv) === k(...DEVICES_ARGV)), 'action must re-read status')

  calls.length = 0
  await provider.act('radio:off')
  assert.deepEqual(calls[0], ['nmcli', 'radio', 'wifi', 'off'])

  calls.length = 0
  await provider.act('rescan')
  assert.deepEqual(calls[0], ['nmcli', 'device', 'wifi', 'rescan'])
})

test('a secured network reports password required without launching nmcli', async () => {
  const { provider, calls } = await provider_of(connected_wifi())
  calls.length = 0
  await provider.act('wifi:Home:Net')
  assert.ok(!calls.some((argv) => argv.includes('connect')), 'must not prompt nmcli for a key')
  const row = rows(provider.menu()).find((entry) => entry.kind === 'label' && entry.tone === 'bad')
  assert.equal(row.label, 'password required for Home:Net')
})

test('an open network connects with exact argv', async () => {
  const { provider, calls } = await provider_of({
    ...open_wifi(),
    [k('nmcli', 'device', 'wifi', 'connect', 'Cafe')]: reply(''),
  })
  calls.length = 0
  await provider.act('wifi:Cafe')
  assert.deepEqual(calls[0], ['nmcli', 'device', 'wifi', 'connect', 'Cafe'])
})

test('a failing action surfaces as a bad label row', async () => {
  const { provider } = await provider_of({
    ...open_wifi(),
    [k('nmcli', 'device', 'wifi', 'connect', 'Cafe')]: reply('', 1, 'Error: Failed to add/activate'),
  })
  await provider.act('wifi:Cafe')
  const row = rows(provider.menu()).find((entry) => entry.kind === 'label' && entry.tone === 'bad')
  assert.ok(row.label.includes('Failed to add/activate'))

  await provider.refresh(999999)
  const kept = rows(provider.menu()).find((entry) => entry.kind === 'label' && entry.tone === 'bad')
  assert.equal(kept.label, row.label, 'a background refresh keeps the last action error visible')
})

test('device and disconnect actions target the right interface', async () => {
  const { provider, calls } = await provider_of({
    ...wired(),
    [k('nmcli', 'device', 'disconnect', 'eth0')]: reply(''),
    [k('nmcli', 'device', 'connect', 'eth0')]: reply(''),
  })
  calls.length = 0
  await provider.act('device:eth0:down')
  assert.deepEqual(calls[0], ['nmcli', 'device', 'disconnect', 'eth0'])
  await provider.act('device:eth0:up')
  assert.deepEqual(calls.find((argv) => argv[2] === 'connect'), ['nmcli', 'device', 'connect', 'eth0'])

  const wifi = await provider_of({
    ...connected_wifi(),
    [k('nmcli', 'device', 'disconnect', 'wlan0')]: reply(''),
  })
  wifi.calls.length = 0
  await wifi.provider.act('disconnect')
  assert.deepEqual(wifi.calls[0], ['nmcli', 'device', 'disconnect', 'wlan0'])
})

test('an unknown action becomes a label row and never reaches nmcli', async () => {
  const { provider, calls } = await provider_of(connected_wifi())
  calls.length = 0
  await provider.act('bogus:nonsense')
  assert.ok(!calls.some((argv) => argv.some((part) => part.includes('nonsense'))))
  const row = rows(provider.menu()).find((entry) => entry.kind === 'label' && entry.tone === 'bad')
  assert.equal(row.label, 'unknown action: bogus:nonsense')
})
