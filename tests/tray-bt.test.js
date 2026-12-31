// bt — the Bluetooth provider over a fake system bus. The fake speaks the exact
// BlueZ interfaces: ObjectManager objects, Properties.Set and Agent1 callbacks.

import { assert, test } from 'test:runner'
import { device_type } from '../src/tray/bt/device.js'
import {
  ADAPTER_IFACE,
  BLUEZ,
  DEVICE_IFACE,
  OBJECT_MANAGER,
  ROOT_PATH,
  UI_TIMEOUT_MS,
} from '../src/tray/bt/bluez.js'
import {
  by_action,
  by_more,
  create_bus,
  device_props,
  flat,
  HEADSET,
  KEYBOARD,
  KEYBOARD_PATH,
  managed,
  MOUSE,
  MOUSE_PATH,
  PHONE,
  PHONE_PATH,
  phone_props,
  sets,
  setup,
  v,
} from './tray-bt-helpers.js'

await test('GetManagedObjects seeds the live adapter, devices, battery and glyphs', async () => {
  const { bus, provider } = await setup()
  assert.deepEqual(bus.calls[0], {
    destination: BLUEZ,
    path: ROOT_PATH,
    interface: OBJECT_MANAGER,
    member: 'GetManagedObjects',
    signature: '',
    body: [],
    timeout: UI_TIMEOUT_MS,
  })
  const element = provider.element()
  assert.equal(element.text, '󰂱')
  assert.equal(element.badge, 1)
  assert.equal(element.level, null)
  assert.equal(element.tone, 'good')
  const model = provider.menu()
  assert.equal(model.title, 'Bluetooth')
  assert.equal(model.subtitle, 'dominux')
  assert.deepEqual(model.sections[0].items.map((entry) => entry.label), ['Bluetooth', 'Scan', 'Discoverable'])
  assert.equal(model.footer, undefined)
  const headset = by_more(model, `bt:more:${HEADSET}`)
  assert.equal(headset.label, 'WH-1000XM4')
  assert.equal(headset.detail, 'Headset · connected')
  assert.equal(headset.icon, '󰋋')
  assert.equal(headset.trailing, '90%')
  assert.equal(headset.action, `device:${HEADSET}:disconnect`)
  assert.equal(by_action(model, `device:${KEYBOARD}:connect`), undefined, 'idle known device is folded')
  assert.equal(by_action(model, `device:pair:${MOUSE}`), undefined, 'discovery is hidden until scanning')
  assert.equal(flat(model).filter((entry) => entry.kind === 'meter').length, 0, 'battery is not a row')
})

await test('three devices plus adapter controls stay within six rows', async () => {
  const { provider } = await setup()
  const rows = flat(provider.menu())
  assert.ok(rows.length <= 6, `compact menu, got ${rows.length} rows`)
  assert.equal(rows.filter((entry) => entry.label === 'WH-1000XM4').length, 1)
  const labels = rows.map((entry) => entry.label).filter((label) => label !== '')
  assert.equal(new Set(labels).size, labels.length, 'no duplicate row labels')
  assert.ok(by_action(provider.menu(), 'bt:known') !== undefined, 'idle paired devices fold behind one row')
  await provider.act('bt:known')
  const known = flat(provider.menu())
  const keyboard = by_action(provider.menu(), `device:${KEYBOARD}:connect`)
  assert.equal(keyboard.label, 'Keyboard')
  assert.equal(keyboard.icon, '󰌌')
  assert.equal(keyboard.trailing, '15%')
  assert.equal(keyboard.tone, 'warn')
  assert.ok(known.length <= 6, `expanded known list, got ${known.length} rows`)
  assert.equal(known.filter((entry) => entry.label === 'Keyboard').length, 1)
  const known_labels = known.map((entry) => entry.label).filter((label) => label !== '')
  assert.equal(new Set(known_labels).size, known_labels.length, 'no duplicate row labels')
  await provider.act('bt:known')
  assert.equal(flat(provider.menu()).length, rows.length)
})

await test('discoverable is a top toggle while powered and checked from Adapter1', async () => {
  const { bus, provider } = await setup()
  const off = by_action(provider.menu(), 'discoverable:on')
  assert.equal(off.checked, false)
  assert.equal(off.kind, 'toggle')
  bus.signal('PropertiesChanged', [ADAPTER_IFACE, new Map([['Discoverable', v('b', true)]]), []])
  assert.equal(by_action(provider.menu(), 'discoverable:off').checked, true)
  bus.signal('PropertiesChanged', [ADAPTER_IFACE, new Map([['Discoverable', v('b', false)]]), []])
  assert.equal(by_action(provider.menu(), 'discoverable:on').checked, false)
  bus.signal('PropertiesChanged', [ADAPTER_IFACE, new Map([['Powered', v('b', false)]]), []])
  assert.equal(by_action(provider.menu(), 'discoverable:on'), undefined)
  assert.equal(by_action(provider.menu(), 'scan:start').disabled, true)
  assert.ok(flat(provider.menu()).some((entry) => entry.label === 'Bluetooth is off'))
})

await test('the ellipsis opens a five-row device context, not the primary action', async () => {
  const { provider } = await setup()
  const base = flat(provider.menu()).length
  await provider.act(`bt:more:${HEADSET}`)
  const model = provider.menu()
  const context = model.sections.find((entry) => entry.title === 'WH-1000XM4')
  assert.ok(context !== undefined, 'context names the device once, as its heading')
  assert.deepEqual(context.items.map((entry) => entry.label), ['Disconnect', 'Trusted', 'Rename', 'Remove', 'Back'])
  assert.equal(context.items.some((entry) => entry.label === 'WH-1000XM4'), false)
  assert.equal(by_more(model, `bt:more:${HEADSET}`).action, `device:${HEADSET}:disconnect`)
  assert.ok(flat(model).length <= base + 5)
  await provider.act('bt:back')
  assert.equal(flat(provider.menu()).length, base)
})

await test('scanning reveals only the six strongest unpaired devices, then folds them away', async () => {
  const objects = managed()
  for (const index of Array.from({ length: 8 }, (_, value) => value)) {
    const hex = index.toString(16).padStart(2, '0').toUpperCase()
    const address = `44:44:44:44:44:${hex}`
    objects.set(
      `/org/bluez/hci0/dev_44_44_44_44_44_${hex}`,
      new Map([[
        DEVICE_IFACE,
        device_props({ address, name: `Extra ${index}`, icon: 'phone', rssi: -20 - index * 5 }),
      ]]),
    )
  }
  const { bus, provider } = await setup({ bus: create_bus({ objects }) })
  bus.signal('PropertiesChanged', [ADAPTER_IFACE, new Map([['Discovering', v('b', true)]]), []])
  const discovered = flat(provider.menu()).filter((entry) => entry.action?.startsWith('device:pair:'))
  assert.equal(discovered.length, 6)
  assert.deepEqual(discovered.map((entry) => entry.label), [
    'Extra 0',
    'Extra 1',
    'Extra 2',
    'Extra 3',
    'Extra 4',
    'Extra 5',
  ])
  bus.signal('PropertiesChanged', [ADAPTER_IFACE, new Map([['Discovering', v('b', false)]]), []])
  assert.equal(flat(provider.menu()).filter((entry) => entry.action?.startsWith('device:pair:')).length, 0)
})

await test('device_type derives a kind from icon, UUID or Class of Device', () => {
  assert.equal(device_type({ icon: 'input-keyboard' }), 'keyboard')
  assert.equal(device_type({ icon: 'audio-headset' }), 'headset')
  assert.equal(device_type({ uuids: ['0000110f-0000-1000-8000-00805f9b34fb'] }), 'gamepad')
  assert.equal(device_type({ class: 0x000540 }), 'keyboard')
  assert.equal(device_type({ class: 0x240404 }), 'headset')
  assert.equal(device_type({ class: 0x00020c }), 'phone')
  assert.equal(device_type({ class: 0x000580 }), 'mouse')
  assert.equal(device_type({}), 'other')
})

await test('InterfacesAdded, InterfacesRemoved and PropertiesChanged update the menu', async () => {
  const { bus, provider } = await setup()
  bus.signal('PropertiesChanged', [
    DEVICE_IFACE,
    new Map([['Connected', v('b', true)], ['RSSI', v('n', -30)]]),
    [],
  ], MOUSE_PATH)
  assert.equal(provider.element().text, '󰂱')
  assert.equal(provider.element().badge, 2)
  assert.equal(by_more(provider.menu(), `bt:more:${MOUSE}`).detail, 'Mouse · connected')
  bus.signal('InterfacesAdded', [PHONE_PATH, new Map([[DEVICE_IFACE, phone_props()]])], '/', OBJECT_MANAGER)
  assert.equal(by_action(provider.menu(), `device:pair:${PHONE}`), undefined, 'a new discovery waits for scanning')
  bus.signal('PropertiesChanged', [ADAPTER_IFACE, new Map([['Discovering', v('b', true)]]), []])
  assert.equal(by_action(provider.menu(), `device:pair:${PHONE}`).icon, '󰏲')
  await provider.act('bt:known')
  assert.equal(by_action(provider.menu(), `device:${KEYBOARD}:connect`).icon, '󰌌')
  bus.signal('InterfacesRemoved', [KEYBOARD_PATH, [DEVICE_IFACE]], '/', OBJECT_MANAGER)
  assert.equal(by_action(provider.menu(), `device:${KEYBOARD}:connect`), undefined)
  assert.equal(provider.element().text, '󰂱')
  assert.equal(provider.element().badge, 2)
})

await test('power, discoverable and scan use Adapter1 and Properties.Set exactly', async () => {
  const { bus, provider, advance } = await setup()
  await provider.act('power:on')
  assert.deepEqual(sets(bus), [
    { iface: ADAPTER_IFACE, name: 'Powered', signature: 'b', value: true },
    { iface: ADAPTER_IFACE, name: 'Pairable', signature: 'b', value: true },
  ])
  await provider.act('power:off')
  assert.deepEqual(sets(bus).slice(-1), [
    { iface: ADAPTER_IFACE, name: 'Powered', signature: 'b', value: false },
  ])
  await provider.act('discoverable:on')
  assert.deepEqual(sets(bus).slice(-1), [
    { iface: ADAPTER_IFACE, name: 'Discoverable', signature: 'b', value: true },
  ])
  await provider.act('scan:start')
  const filter = bus.calls.find((request) => request.member === 'SetDiscoveryFilter')
  assert.equal(filter.interface, ADAPTER_IFACE)
  assert.equal(filter.signature, 'a{sv}')
  assert.equal(filter.body[0].get('Transport').value, 'auto')
  assert.equal(filter.body[0].get('DuplicateData').value, false)
  assert.ok(bus.calls.some((request) => request.member === 'StartDiscovery'))
  bus.signal('PropertiesChanged', [ADAPTER_IFACE, new Map([['Discovering', v('b', true)]]), []])
  await advance(30001)
  const stops = bus.calls.filter((request) => request.member === 'StopDiscovery')
  assert.equal(stops.length, 1)
  assert.equal(stops[0].interface, ADAPTER_IFACE)
})
