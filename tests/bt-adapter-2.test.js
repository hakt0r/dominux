import { assert, test } from 'test:runner'
import { create_service } from '../src/bt/service.js'
import { create_rfkill } from '../src/bt/rfkill.js'
import { create_discovery } from '../src/bt/discovery.js'
import { decode_frame, encode_frame } from '../src/bt/mgmt/codec.js'
import { MGMT_EV, parse_bdaddr, SETTINGS, STATUS } from '../src/bt/mgmt/events.js'
import { MGMT_OP } from '../src/bt/mgmt/ops.js'
import {
  ADAPTER_IFACE,
  BATTERY_IFACE,
  BLUEZ_NAME,
  DBUS_IFACE,
  DBUS_PATH,
  DEVICE_IFACE,
  ERROR,
  INTROSPECTABLE,
  MEDIA_CONTROL_IFACE,
  OBJECT_MANAGER,
  PROPERTIES,
} from '../src/bt/dbus/names.js'
import {
  A2DP,
  ad,
  ADAPTER,
  ADAPTER_PATH,
  addr_info,
  class_ad,
  concat,
  create_bus,
  create_mgmt,
  dec_text,
  eir,
  enc,
  flags_ad,
  flatten,
  get_property,
  HEADSET,
  HEADSET_PATH,
  HR,
  index_list_payload,
  info_payload,
  key_bytes,
  KEYBOARD,
  managed,
  matches,
  name_ad,
  PHONE,
  push_connected,
  push_device_event,
  push_device_found,
  push_event_discovering,
  push_new_settings,
  set_property,
  settle,
  setup,
  tx_ad,
  u16le,
  u32le,
  uuid16_ad,
  v,
} from './bt-adapter-helpers.js'
await test('Device1 upserts from DEVICE_FOUND/EIR, updates properties, battery, connection and removal', async () => {
  const { bus, mgmt, service, advance } = await setup()
  await advance(1)
  bus.sent.length = 0
  const block = eir(flags_ad(0x06), name_ad('WH-1000XM4'), class_ad(0x240404), uuid16_ad(0x110b), tx_ad(-4))
  push_device_found(mgmt, { address: HEADSET, address_type: 0, rssi: -40, eir: block })
  await advance(1)
  const added = flatten(bus.sent, 'InterfacesAdded')
  assert.equal(added.length, 1)
  assert.equal(added[0].signature, 'oa{sa{sv}}')
  assert.equal(added[0].body[0], HEADSET_PATH)
  const interfaces = added[0].body[1]
  const device = interfaces.get(DEVICE_IFACE)
  assert.deepEqual(device.get('Address'), v('s', HEADSET))
  assert.deepEqual(device.get('AddressType'), v('s', 'public'))
  assert.deepEqual(device.get('Name'), v('s', 'WH-1000XM4'))
  assert.deepEqual(device.get('Alias'), v('s', 'WH-1000XM4'))
  assert.deepEqual(device.get('Icon'), v('s', 'audio-headset'))
  assert.deepEqual(device.get('Class'), v('u', 0x240404))
  assert.deepEqual(device.get('UUIDs'), v('as', [A2DP]))
  assert.deepEqual(device.get('RSSI'), v('n', -40))
  assert.deepEqual(device.get('TxPower'), v('n', -4))
  assert.deepEqual(device.get('Paired'), v('b', false))
  assert.deepEqual(device.get('Bonded'), v('b', false))
  assert.deepEqual(device.get('Connected'), v('b', false))
  assert.deepEqual(device.get('Trusted'), v('b', false))
  assert.deepEqual(device.get('Blocked'), v('b', false))
  assert.deepEqual(device.get('WakeAllowed'), v('b', false))
  assert.deepEqual(device.get('Adapter'), v('o', ADAPTER_PATH))
  assert.deepEqual(device.get('LegacyPairing'), v('b', false))
  assert.deepEqual(device.get('ServicesResolved'), v('b', false))
  assert.ok(interfaces.has(MEDIA_CONTROL_IFACE))
  assert.equal(interfaces.has(BATTERY_IFACE), false)

  bus.sent.length = 0
  await set_property(bus, HEADSET_PATH, DEVICE_IFACE, 'Trusted', 'b', true)
  await set_property(bus, HEADSET_PATH, DEVICE_IFACE, 'Alias', 's', 'Headphones')
  await set_property(bus, HEADSET_PATH, DEVICE_IFACE, 'WakeAllowed', 'b', true)
  await advance(1)
  const changes = flatten(bus.sent, 'PropertiesChanged')
  assert.equal(changes.length, 1)
  assert.equal(changes[0].path, HEADSET_PATH)
  assert.equal(changes[0].body[0], DEVICE_IFACE)
  assert.deepEqual(changes[0].body[1].get('Trusted'), v('b', true))
  assert.deepEqual(changes[0].body[1].get('Alias'), v('s', 'Headphones'))
  assert.deepEqual(changes[0].body[1].get('WakeAllowed'), v('b', true))
  const alias_prop = await get_property(bus, HEADSET_PATH, DEVICE_IFACE, 'Name')
  assert.deepEqual(alias_prop.body[0], v('s', 'WH-1000XM4'))

  const blocked = await set_property(bus, HEADSET_PATH, DEVICE_IFACE, 'Blocked', 'b', true)
  assert.equal(blocked.reply.type, 'method_return')
  const block_frame = mgmt.frames.filter((frame) => frame.opcode === MGMT_OP.BLOCK_DEVICE).at(-1)
  assert.equal(block_frame.index, 0)
  assert.equal(block_frame.payload[6], 0)
  await advance(1)
  const blocked_prop = await get_property(bus, HEADSET_PATH, DEVICE_IFACE, 'Blocked')
  assert.deepEqual(blocked_prop.body[0], v('b', true))

  bus.sent.length = 0
  push_connected(mgmt, { address: HEADSET, address_type: 0 })
  await advance(1)
  const connected = await get_property(bus, HEADSET_PATH, DEVICE_IFACE, 'Connected')
  assert.deepEqual(connected.body[0], v('b', true))

  bus.sent.length = 0
  service.host(0).set_battery(HEADSET, 87)
  await advance(1)
  const battery_added = flatten(bus.sent, 'InterfacesAdded')
  assert.equal(battery_added.length, 1)
  assert.equal(battery_added[0].body[0], HEADSET_PATH)
  assert.deepEqual(battery_added[0].body[1].get(BATTERY_IFACE).get('Percentage'), v('y', 87))

  bus.sent.length = 0
  service.host(0).set_battery(HEADSET, 90)
  await advance(1)
  const battery_changed = flatten(bus.sent, 'PropertiesChanged')
  assert.equal(battery_changed.length, 1)
  assert.equal(battery_changed[0].body[0], BATTERY_IFACE)
  assert.deepEqual(battery_changed[0].body[1].get('Percentage'), v('y', 90))

  bus.sent.length = 0
  push_device_event(mgmt, MGMT_EV.DEVICE_DISCONNECTED, { address: HEADSET }, [0x13])
  await advance(1)
  const disconnected = await get_property(bus, HEADSET_PATH, DEVICE_IFACE, 'Connected')
  assert.deepEqual(disconnected.body[0], v('b', false))
  const signal = bus.sent.find((entry) => entry.interface === DEVICE_IFACE && entry.member === 'Disconnected')
  assert.ok(signal !== undefined)
  assert.equal(signal.signature, 'ss')
  assert.equal(signal.body[0], 'org.bluez.Reason.Remote')
  assert.equal(signal.body[1], '19')

  bus.sent.length = 0
  push_device_event(mgmt, MGMT_EV.CONNECT_FAILED, { address: HEADSET }, [STATUS.AUTH_FAILED])
  await advance(1)
  const failed_signal = bus.sent.find((entry) => entry.interface === DEVICE_IFACE && entry.member === 'Disconnected')
  assert.equal(failed_signal.body[0], 'org.bluez.Reason.Authentication')

  bus.sent.length = 0
  const remove = await bus.invoke({
    path: ADAPTER_PATH,
    interface: ADAPTER_IFACE,
    member: 'RemoveDevice',
    signature: 'o',
    body: [HEADSET_PATH],
  })
  assert.equal(remove.reply.type, 'method_return')
  assert.ok(mgmt.frames.some((frame) => frame.opcode === MGMT_OP.UNPAIR_DEVICE))
  assert.ok(mgmt.frames.some((frame) => frame.opcode === MGMT_OP.REMOVE_DEVICE))
  await advance(1)
  const removed = flatten(bus.sent, 'InterfacesRemoved')
  assert.equal(removed.length, 1)
  assert.equal(removed[0].signature, 'oas')
  assert.equal(removed[0].body[0], HEADSET_PATH)
  assert.ok(removed[0].body[1].includes(DEVICE_IFACE))
  assert.ok(removed[0].body[1].includes(BATTERY_IFACE))
  const objects = await managed(bus)
  assert.equal(objects.has(HEADSET_PATH), false)
  const missing = await bus.invoke({
    path: ADAPTER_PATH,
    interface: ADAPTER_IFACE,
    member: 'RemoveDevice',
    signature: 'o',
    body: [HEADSET_PATH],
  })
  assert.equal(missing.reply.errorName, ERROR.DoesNotExist)
  service.stop()
})
await test('rfkill drives PowerState and blocks Set Powered with NotReady', async () => {
  let blocked = true
  const bus = create_bus()
  const mgmt = create_mgmt({ info: { current_settings: SETTINGS.CONNECTABLE | SETTINGS.BONDABLE } })
  let clock = 1000
  const rfkill = create_rfkill({ read: () => [{ type: 'bluetooth', soft: blocked, hard: false }], now: () => clock })
  const service = create_service({ bus, transport: mgmt.transport, store: null, now: () => clock, rfkill })
  assert.equal(await service.start(), true)
  await service.tick()
  const power_state = await get_property(bus, ADAPTER_PATH, ADAPTER_IFACE, 'PowerState')
  assert.deepEqual(power_state.body[0], v('s', 'off-blocked'))
  mgmt.frames.length = 0
  const set_power = await set_property(bus, ADAPTER_PATH, ADAPTER_IFACE, 'Powered', 'b', true)
  assert.equal(set_power.reply.type, 'error')
  assert.equal(set_power.reply.errorName, ERROR.NotReady)
  assert.equal(mgmt.frames.some((frame) => frame.opcode === MGMT_OP.SET_POWERED), false)

  blocked = false
  clock += 1001
  bus.sent.length = 0
  await service.tick()
  const unblocked = await get_property(bus, ADAPTER_PATH, ADAPTER_IFACE, 'PowerState')
  assert.deepEqual(unblocked.body[0], v('s', 'off'))
  assert.ok(flatten(bus.sent, 'PropertiesChanged').some((entry) => entry.body[1].has('PowerState')))
  service.stop()
})
await test('NEW_SETTINGS power off disconnects devices and INDEX_ADDED/REMOVED manages adapters', async () => {
  const { bus, mgmt, service, advance } = await setup({ indexes: [0] })
  await advance(1)
  push_device_found(mgmt, { address: HEADSET, address_type: 0, rssi: -40, eir: eir(name_ad('Phone')) })
  await advance(1)
  push_connected(mgmt, { address: HEADSET, address_type: 0 })
  await advance(1)
  assert.deepEqual((await get_property(bus, HEADSET_PATH, DEVICE_IFACE, 'Connected')).body[0], v('b', true))
  bus.sent.length = 0
  push_new_settings(mgmt, 0, SETTINGS.CONNECTABLE | SETTINGS.BONDABLE)
  await advance(1)
  assert.deepEqual((await get_property(bus, HEADSET_PATH, DEVICE_IFACE, 'Connected')).body[0], v('b', false))
  assert.deepEqual((await get_property(bus, ADAPTER_PATH, ADAPTER_IFACE, 'Powered')).body[0], v('b', false))

  mgmt.state.indexes = [0, 1]
  mgmt.push_event(MGMT_EV.INDEX_ADDED, 1)
  await settle()
  await advance(1)
  const objects = await managed(bus)
  assert.ok(objects.has('/org/bluez/hci1'))
  assert.ok(mgmt.frames.some((frame) => frame.opcode === MGMT_OP.READ_INFO && frame.index === 1))
  mgmt.push_event(MGMT_EV.INDEX_REMOVED, 1)
  await advance(1)
  const after = await managed(bus)
  assert.equal(after.has('/org/bluez/hci1'), false)
  service.stop()
})
