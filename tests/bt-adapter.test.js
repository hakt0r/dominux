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
await test('service start reads version, commands, indexes and info and publishes Adapter1 exactly', async () => {
  const { bus, mgmt, service, advance } = await setup()
  assert.deepEqual(mgmt.frames.slice(0, 4).map((frame) => frame.opcode), [
    MGMT_OP.READ_VERSION,
    MGMT_OP.READ_COMMANDS,
    MGMT_OP.READ_INDEX_LIST,
    MGMT_OP.READ_INFO,
  ])
  assert.equal(mgmt.frames[3].index, 0)
  assert.deepEqual(bus.names[0], { name: 'org.bluez', flags: 0 })
  await advance(1)
  const objects = await managed(bus)
  const adapter = objects.get(ADAPTER_PATH).get(ADAPTER_IFACE)
  assert.deepEqual(adapter.get('Address'), v('s', ADAPTER))
  assert.deepEqual(adapter.get('AddressType'), v('s', 'public'))
  assert.deepEqual(adapter.get('Name'), v('s', 'dominux'))
  assert.deepEqual(adapter.get('Alias'), v('s', 'dominux'))
  assert.deepEqual(adapter.get('Class'), v('u', 0x00010c))
  assert.deepEqual(adapter.get('Powered'), v('b', true))
  assert.deepEqual(adapter.get('PowerState'), v('s', 'on'))
  assert.deepEqual(adapter.get('Connectable'), v('b', true))
  assert.deepEqual(adapter.get('Pairable'), v('b', true))
  assert.deepEqual(adapter.get('Discoverable'), v('b', false))
  assert.deepEqual(adapter.get('DiscoverableTimeout'), v('u', 180))
  assert.deepEqual(adapter.get('PairableTimeout'), v('u', 0))
  assert.deepEqual(adapter.get('Discovering'), v('b', false))
  assert.ok(adapter.get('UUIDs').value.includes('00001124-0000-1000-8000-00805f9b34fb'))
  assert.equal(adapter.get('Modalias').signature, 's')
  assert.deepEqual(adapter.get('Roles'), v('as', ['central', 'peripheral']))
  assert.deepEqual(adapter.get('Manufacturer'), v('q', 0x000f))
  assert.deepEqual(adapter.get('Version'), v('y', 0x0b))

  const filters = await bus.invoke({
    path: ADAPTER_PATH,
    interface: ADAPTER_IFACE,
    member: 'GetDiscoveryFilters',
  })
  assert.equal(filters.reply.signature, 'as')
  assert.ok(filters.reply.body[0].includes('Transport'))
  assert.ok(filters.reply.body[0].includes('UUIDs'))

  const introspect = await bus.invoke({
    path: ADAPTER_PATH,
    interface: INTROSPECTABLE,
    member: 'Introspect',
  })
  assert.ok(introspect.reply.body[0].includes('<interface name="org.bluez.Adapter1">'))
  assert.ok(introspect.reply.body[0].includes('StartDiscovery'))
  service.stop()
})
await test('adapter property writes send mgmt frames and coalesce batched PropertiesChanged', async () => {
  const { bus, mgmt, service, advance } = await setup()
  await advance(1)
  bus.sent.length = 0
  mgmt.frames.length = 0
  const off = await set_property(bus, ADAPTER_PATH, ADAPTER_IFACE, 'Powered', 'b', false)
  assert.equal(off.reply.type, 'method_return')
  assert.equal(mgmt.frames.at(-1).opcode, MGMT_OP.SET_POWERED)
  assert.equal(mgmt.frames.at(-1).payload[0], 0)
  const pairable = await set_property(bus, ADAPTER_PATH, ADAPTER_IFACE, 'Pairable', 'b', false)
  assert.equal(pairable.reply.type, 'method_return')
  assert.equal(mgmt.frames.at(-1).opcode, MGMT_OP.SET_BONDABLE)
  assert.equal(mgmt.frames.at(-1).payload[0], 0)
  assert.equal(bus.sent.filter((entry) => entry.member === 'PropertiesChanged').length, 0)
  await advance(1)
  const changed = flatten(bus.sent, 'PropertiesChanged')
  assert.equal(changed.length, 1)
  assert.equal(changed[0].body[0], ADAPTER_IFACE)
  assert.deepEqual(changed[0].body[1].get('Powered'), v('b', false))
  assert.deepEqual(changed[0].body[1].get('PowerState'), v('s', 'off'))
  assert.deepEqual(changed[0].body[1].get('Pairable'), v('b', false))

  bus.sent.length = 0
  await set_property(bus, ADAPTER_PATH, ADAPTER_IFACE, 'Powered', 'b', true)
  const discoverable = await set_property(bus, ADAPTER_PATH, ADAPTER_IFACE, 'Discoverable', 'b', true)
  assert.equal(discoverable.reply.type, 'method_return')
  const set_disc = mgmt.frames.filter((frame) => frame.opcode === MGMT_OP.SET_DISCOVERABLE).at(-1)
  assert.equal(set_disc.payload[0], 1)
  assert.equal(set_disc.payload[1] | (set_disc.payload[2] << 8), 180)
  const alias = await set_property(bus, ADAPTER_PATH, ADAPTER_IFACE, 'Alias', 's', 'Lab Box')
  assert.equal(alias.reply.type, 'method_return')
  const local_name = mgmt.frames.filter((frame) => frame.opcode === MGMT_OP.SET_LOCAL_NAME).at(-1)
  assert.ok(dec_text(local_name.payload).startsWith('Lab Box'))
  await advance(1)
  const alias_prop = await get_property(bus, ADAPTER_PATH, ADAPTER_IFACE, 'Alias')
  assert.deepEqual(alias_prop.body[0], v('s', 'Lab Box'))
  const discoverable_prop = await get_property(bus, ADAPTER_PATH, ADAPTER_IFACE, 'Discoverable')
  assert.deepEqual(discoverable_prop.body[0], v('b', true))

  push_new_settings(mgmt, 0, SETTINGS.CONNECTABLE | SETTINGS.BONDABLE)
  await advance(1)
  const off_prop = await get_property(bus, ADAPTER_PATH, ADAPTER_IFACE, 'Powered')
  assert.deepEqual(off_prop.body[0], v('b', false))
  const power_state = await get_property(bus, ADAPTER_PATH, ADAPTER_IFACE, 'PowerState')
  assert.deepEqual(power_state.body[0], v('s', 'off'))
  service.stop()
})
await test('discovery sessions refcount per sender, select transport by filter and clean up on disconnect', async () => {
  const { bus, mgmt, service, advance } = await setup()
  await advance(1)
  mgmt.frames.length = 0

  const filter = new Map([
    ['Transport', v('s', 'le')],
    ['DuplicateData', v('b', true)],
    ['RSSI', v('n', -60)],
    ['UUIDs', v('as', [HR])],
  ])
  const set_filter = await bus.invoke({
    sender: ':1.20',
    path: ADAPTER_PATH,
    interface: ADAPTER_IFACE,
    member: 'SetDiscoveryFilter',
    signature: 'a{sv}',
    body: [filter],
  })
  assert.equal(set_filter.reply.type, 'method_return')
  const start_a = await bus.invoke({
    sender: ':1.20',
    path: ADAPTER_PATH,
    interface: ADAPTER_IFACE,
    member: 'StartDiscovery',
  })
  assert.equal(start_a.reply.type, 'method_return')
  const started_le = mgmt.frames.filter((frame) => frame.opcode === MGMT_OP.START_DISCOVERY)
  assert.equal(started_le.length, 1)
  assert.equal(started_le[0].payload[0], 6)
  const duplicate = await bus.invoke({
    sender: ':1.20',
    path: ADAPTER_PATH,
    interface: ADAPTER_IFACE,
    member: 'StartDiscovery',
  })
  assert.equal(duplicate.reply.type, 'error')
  assert.equal(duplicate.reply.errorName, ERROR.AlreadyExists)

  push_event_discovering(mgmt, 0, 6, true)
  await advance(1)
  const discovering = await get_property(bus, ADAPTER_PATH, ADAPTER_IFACE, 'Discovering')
  assert.deepEqual(discovering.body[0], v('b', true))

  const start_b = await bus.invoke({
    sender: ':1.21',
    path: ADAPTER_PATH,
    interface: ADAPTER_IFACE,
    member: 'StartDiscovery',
  })
  assert.equal(start_b.reply.type, 'method_return')
  const starts = mgmt.frames.filter((frame) => frame.opcode === MGMT_OP.START_DISCOVERY)
  const stops = mgmt.frames.filter((frame) => frame.opcode === MGMT_OP.STOP_DISCOVERY)
  assert.equal(starts.at(-1).payload[0], 7)
  assert.equal(stops.at(-1).payload[0], 6)
  const stop_a = await bus.invoke({
    sender: ':1.20',
    path: ADAPTER_PATH,
    interface: ADAPTER_IFACE,
    member: 'StopDiscovery',
  })
  assert.equal(stop_a.reply.type, 'method_return')
  const stop_b = await bus.invoke({
    sender: ':1.21',
    path: ADAPTER_PATH,
    interface: ADAPTER_IFACE,
    member: 'StopDiscovery',
  })
  assert.equal(stop_b.reply.type, 'method_return')
  assert.equal(mgmt.frames.filter((frame) => frame.opcode === MGMT_OP.STOP_DISCOVERY).at(-1).payload[0], 7)
  const stop_again = await bus.invoke({
    sender: ':1.21',
    path: ADAPTER_PATH,
    interface: ADAPTER_IFACE,
    member: 'StopDiscovery',
  })
  assert.equal(stop_again.reply.type, 'error')
  assert.equal(stop_again.reply.errorName, ERROR.Failed)

  const bad_filter = await bus.invoke({
    sender: ':1.22',
    path: ADAPTER_PATH,
    interface: ADAPTER_IFACE,
    member: 'SetDiscoveryFilter',
    signature: 'a{sv}',
    body: [new Map([['Bogus', v('b', true)]])],
  })
  assert.equal(bad_filter.reply.errorName, ERROR.InvalidArguments)
  const bad_transport = await bus.invoke({
    sender: ':1.22',
    path: ADAPTER_PATH,
    interface: ADAPTER_IFACE,
    member: 'SetDiscoveryFilter',
    signature: 'a{sv}',
    body: [new Map([['Transport', v('s', 'carrier-pigeon')]])],
  })
  assert.equal(bad_transport.reply.errorName, ERROR.InvalidArguments)

  const start_c = await bus.invoke({
    sender: ':1.23',
    path: ADAPTER_PATH,
    interface: ADAPTER_IFACE,
    member: 'StartDiscovery',
  })
  assert.equal(start_c.reply.type, 'method_return')
  const before_count = mgmt.frames.filter((frame) => frame.opcode === MGMT_OP.STOP_DISCOVERY).length
  await bus.signal({
    path: DBUS_PATH,
    interface: DBUS_IFACE,
    member: 'NameOwnerChanged',
    signature: 'sss',
    body: [':1.23', ':', ''],
  })
  await settle()
  assert.ok(mgmt.frames.filter((frame) => frame.opcode === MGMT_OP.STOP_DISCOVERY).length > before_count)

  await set_property(bus, ADAPTER_PATH, ADAPTER_IFACE, 'Powered', 'b', false)
  await advance(1)
  const off_start = await bus.invoke({
    sender: ':1.24',
    path: ADAPTER_PATH,
    interface: ADAPTER_IFACE,
    member: 'StartDiscovery',
  })
  assert.equal(off_start.reply.errorName, ERROR.NotReady)
  const off_filter = await bus.invoke({
    sender: ':1.24',
    path: ADAPTER_PATH,
    interface: ADAPTER_IFACE,
    member: 'SetDiscoveryFilter',
    signature: 'a{sv}',
    body: [new Map()],
  })
  assert.equal(off_filter.reply.errorName, ERROR.NotReady)
  service.stop()
})
await test('discovery filters and duplicate-data suppression work on records', async () => {
  const frames = []
  const discovery = create_discovery({
    index: 0,
    request: async (frame) => {
      frames.push(decode_frame(frame))
      return { event: MGMT_EV.CMD_COMPLETE, index: 0, opcode: 0, status: 0, data: new Uint8Array(0) }
    },
    now: () => 1000,
  })
  assert.equal(
    await discovery.set_filter(
      ':1.1',
      new Map([
        ['Transport', v('s', 'le')],
        ['RSSI', v('n', -70)],
        ['UUIDs', v('as', [HR])],
      ]),
    ),
    null,
  )
  assert.equal(await discovery.start(':1.1'), null)
  assert.equal(frames.at(-1).opcode, MGMT_OP.START_DISCOVERY)
  assert.equal(frames.at(-1).payload[0], 6)
  const parsed = { name: 'Band', flags: 0x06, uuids16: [HR], uuids32: [], uuids128: [], tx_power: -4, device_class: 0 }
  const event = { address: HEADSET, address_type: 1, rssi: -50 }
  assert.equal(discovery.accepts(event, parsed), true)
  assert.equal(discovery.accepts(event, parsed), false)
  assert.equal(discovery.accepts({ ...event, rssi: -80 }, parsed), false)
  assert.equal(discovery.accepts({ ...event, address_type: 0 }, parsed), false)
  assert.equal(discovery.accepts(event, { ...parsed, uuids16: [] }), false)
  assert.equal(await discovery.set_filter(':1.1', new Map([['DuplicateData', v('b', true)]])), null)
  assert.equal(discovery.accepts({ ...event, rssi: -50 }, parsed), true)
  assert.equal(discovery.accepts({ ...event, rssi: -50 }, parsed), true)
  assert.equal(await discovery.stop(':1.1'), null)
  assert.equal(frames.at(-1).opcode, MGMT_OP.STOP_DISCOVERY)
})
