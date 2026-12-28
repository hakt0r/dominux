import { assert, test } from 'test:runner'
import { DXBT } from '../src/backend/bt.js'
import {
  ATT_ERROR,
  ATT_OP,
  decode_pdu,
  encode_error_response,
  encode_exchange_mtu_response,
  encode_execute_write_response,
  encode_find_by_type_value_response,
  encode_find_information_response,
  encode_handle_value_confirmation,
  encode_handle_value_indication,
  encode_handle_value_notification,
  encode_prepare_write_response,
  encode_read_blob_response,
  encode_read_by_group_type_response,
  encode_read_by_type_response,
  encode_read_response,
  encode_uuid_width,
  encode_write_response,
  read_u16le,
  u16le,
} from '../src/bt/profiles/att/index.js'
import { create_gatt_client } from '../src/bt/profiles/gatt/client.js'
import {
  GATT_CHARACTERISTIC as CHAR,
  GATT_DESCRIPTOR as DESC,
  GATT_PROPERTIES as PROP,
  GATT_SERVICE as SERVICE,
} from '../src/bt/profiles/gatt/constants.js'
import { normalize_gatt_uuid, same_uuid } from '../src/bt/profiles/gatt/uuid.js'
import { create_hogp_host, is_hogp_device, setup_hogp } from '../src/bt/profiles/hogp/index.js'
import { parse_report_map } from '../src/bt/profiles/hogp/report_map.js'
import { create_uhid_bridge } from '../src/bt/profiles/hogp/uhid.js'
import { create_service } from '../src/bt/service.js'
import { create_rfkill } from '../src/bt/rfkill.js'
import { decode_header } from '../src/bt/mgmt/codec.js'
import { MGMT_EV, parse_bdaddr, SETTINGS } from '../src/bt/mgmt/events.js'
import { MGMT_OP } from '../src/bt/mgmt/ops.js'
import { BATTERY_IFACE, BLUEZ_NAME, DEVICE_IFACE } from '../src/bt/dbus/names.js'
import {
  body,
  bytes,
  concat,
  create_fixture,
  create_transport,
  EMPTY,
  enc,
  err,
  INDICATE_UUID,
  PNP_ID,
  REPORT_MAP,
  setup_client,
} from './bt-gatt-helpers.js'
import {
  BLE_DEVICE,
  BLE_PATH,
  create_att_socket_native,
  create_bus,
  create_fake_mgmt,
  create_fake_uhid_native,
  eir_of,
} from './bt-gatt-host-helpers.js'
await test('HOGP degrades as an error when /dev/uhid is unavailable', async () => {
  const fixture = create_fixture()
  const { gatt } = await setup_client(fixture)
  await gatt.exchange_mtu(247)
  await gatt.discover_all()
  const native = create_fake_uhid_native({ available: false })
  const uhid = create_uhid_bridge({ native })
  const failed = await setup_hogp({ gatt, uhid, record: { name: 'Keyboard' } })
  assert.ok(failed instanceof Error)
  assert.equal(native.calls.filter((entry) => entry.name === 'uhid_create').length, 0)
  assert.equal(native.calls.filter((entry) => entry.name === 'uhid_send').length, 0)
})
await test('parse_report_map summarizes input, output and feature reports', () => {
  const parsed = parse_report_map(REPORT_MAP)
  assert.ok(!(parsed instanceof Error), parsed?.message)
  assert.equal(parsed.uses_report_ids, true)
  assert.equal(parsed.has_report_ids, true)
  assert.equal(parsed.max_report_id, 2)
  assert.equal(parsed.report_count, 3)
  assert.deepEqual(
    parsed.reports.map((report) => ({ id: report.id, type: report.type, byte_size: report.byte_size })),
    [{ id: 1, type: 1, byte_size: 8 }, { id: 1, type: 2, byte_size: 4 }, { id: 2, type: 3, byte_size: 2 }],
  )
})
await test('is_hogp_device distinguishes BLE HOGP from classic HID by UUID and address type', () => {
  const full_hogp = normalize_gatt_uuid(0x1812)
  const full_classic = normalize_gatt_uuid(0x1124)
  assert.equal(is_hogp_device({ uuids: [full_hogp], address_type: 0 }), true)
  assert.equal(is_hogp_device({ uuids: [full_classic, full_hogp], address_type: 0 }), false)
  assert.equal(is_hogp_device({ uuids: [full_classic], address_type: 1 }), true)
  assert.equal(is_hogp_device({ uuids: [], icon: 'input-mouse', address_type: 2 }), true)
  assert.equal(is_hogp_device({ uuids: [full_classic], icon: 'input-keyboard', address_type: 0 }), false)
  assert.equal(is_hogp_device(null), false)
})
await test('HOGP host opens ATT CID 4 with BT_SECURITY, polls reports and cleans up disconnect', async () => {
  const fixture = create_fixture()
  const native = create_att_socket_native({ fixture, fragment: true })
  const batteries = []
  const host = create_hogp_host({
    native,
    now: () => 1000,
    wait: async () => {},
    on_battery: (address, level) => batteries.push([address, level]),
  })
  const connected = await host.connect({
    address: 'AA:BB:CC:DD:EE:FF',
    address_type: 1,
    record: { name: 'Keyboard' },
  })
  assert.ok(!(connected instanceof Error), connected?.message)
  assert.deepEqual(host.connected(), ['AA:BB:CC:DD:EE:FF'])
  const socket = native.calls.find((entry) => entry.name === 'sock_open')
  assert.equal(socket.proto, DXBT.PROTO.L2CAP)
  const security = native.calls.find((entry) => entry.name === 'set_security')
  assert.equal(security.level, DXBT.SECURITY_MEDIUM)
  const connect = native.calls.find((entry) => entry.name === 'l2cap_connect')
  assert.deepEqual(
    {
      fd: connect.fd,
      address: connect.address,
      address_type: connect.address_type,
      psm: connect.psm,
      cid: connect.cid,
    },
    { fd: socket.fd, address: 'AA:BB:CC:DD:EE:FF', address_type: 1, psm: 0, cid: DXBT.L2CAP_CID_ATT },
  )
  assert.deepEqual(batteries, [['AA:BB:CC:DD:EE:FF', 87]])
  assert.ok(native.calls.some((entry) => entry.name === 'uhid_create'))

  native.queue_for(socket.fd, encode_handle_value_notification(fixture.handles.report_input, bytes(7, 8)))
  assert.equal(await host.poll(), 1)
  const sent = native.calls.filter((entry) => entry.name === 'uhid_send')
  assert.equal(sent.length, 1)
  assert.equal(sent[0].report_id, 1)
  assert.deepEqual(sent[0].data, bytes(7, 8))

  assert.equal(await host.disconnect('AA:BB:CC:DD:EE:FF'), null)
  assert.deepEqual(host.connected(), [])
  assert.equal(native.calls.filter((entry) => entry.name === 'uhid_destroy').length, 1)
  assert.equal(native.calls.filter((entry) => entry.name === 'close').length, 1)

  const again = await host.connect({ address: 'AA:BB:CC:DD:EE:FF', address_type: 1, record: { name: 'Keyboard' } })
  assert.ok(!(again instanceof Error), again?.message)
  assert.equal(native.calls.filter((entry) => entry.name === 'uhid_create').length, 2)
  assert.equal(await host.disconnect_all(), null)
})
await test('service Device1.Connect routes BLE HOGP, publishes Battery1 and cleans up on disconnect', async () => {
  const fixture = create_fixture()
  const native = create_att_socket_native({ fixture })
  const bus = create_bus()
  const client = create_fake_mgmt()
  const now = () => 1000
  const service = create_service({
    bus,
    client,
    store: null,
    now,
    native,
    rfkill: create_rfkill({ read: () => [], now }),
  })
  assert.equal(await service.start(), true)
  await service.tick()
  service.handle_event({
    event: MGMT_EV.DEVICE_FOUND,
    index: 0,
    address: BLE_DEVICE,
    address_type: 1,
    rssi: -40,
    flags: 0,
    eir: eir_of('BLE Keyboard'),
  })
  await service.tick()
  const connected = await bus.invoke({
    path: BLE_PATH,
    interface: DEVICE_IFACE,
    member: 'Connect',
  })
  assert.equal(connected.reply.type, 'method_return')
  await service.tick()
  assert.ok(native.calls.some((entry) => entry.name === 'uhid_create'))
  const battery_added = bus.sent.filter((entry) =>
    entry.type === 'signal' && entry.member === 'InterfacesAdded' && entry.body?.[0] === BLE_PATH
  )
  assert.ok(battery_added.some((entry) => entry.body?.[1]?.get?.(BATTERY_IFACE)?.get('Percentage')?.value === 87))
  assert.equal(service.host(0).hogp !== null, true)
  assert.equal(service.host(0).devices.get(BLE_DEVICE).services_resolved, true)

  const fd = native.calls.find((entry) => entry.name === 'sock_open').fd
  native.queue_for(fd, encode_handle_value_notification(fixture.handles.report_input, bytes(9, 9)))
  await service.tick()
  const sent = native.calls.filter((entry) => entry.name === 'uhid_send')
  assert.equal(sent.length, 1)
  assert.equal(sent[0].report_id, 1)

  service.handle_event({
    event: MGMT_EV.DEVICE_DISCONNECTED,
    index: 0,
    address: BLE_DEVICE,
    address_type: 1,
    reason: 0x13,
  })
  await service.tick()
  assert.equal(native.calls.filter((entry) => entry.name === 'uhid_destroy').length, 1)
  assert.equal(native.calls.filter((entry) => entry.name === 'close').length, 1)
  await service.stop()
})
await test('HOGP host fails cleanly when uhid is missing while ATT cleanup runs', async () => {
  const fixture = create_fixture()
  const native = create_att_socket_native({ fixture, uhid: false })
  const host = create_hogp_host({ native, now: () => 1000, wait: async () => {} })
  const failed = await host.connect({ address: BLE_DEVICE, address_type: 1, record: { name: 'Keyboard' } })
  assert.ok(failed instanceof Error)
  assert.equal(host.connected().length, 0)
  assert.equal(native.calls.filter((entry) => entry.name === 'uhid_create').length, 0)
  assert.equal(native.calls.filter((entry) => entry.name === 'close').length, 1)
})
