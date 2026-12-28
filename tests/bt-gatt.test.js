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
await test('GATT discovers services, characteristics, descriptors and negotiates MTU', async () => {
  const fixture = create_fixture({ mtu: 64 })
  const transport = create_transport(fixture)
  const updates = []
  const gatt = create_gatt_client({
    request: transport.request,
    send: transport.send,
    on_mtu: (mtu) => updates.push(mtu),
  })
  const mtu = await gatt.exchange_mtu(247)
  assert.equal(mtu, 64)
  assert.equal(gatt.mtu, 64)
  assert.deepEqual(updates, [64])
  const database = await gatt.discover_all()
  assert.ok(!(database instanceof Error), database?.message)
  assert.equal(database.services.length, 4)
  assert.equal(gatt.find_service(SERVICE.HID).uuid, normalize_gatt_uuid(SERVICE.HID))
  assert.equal(gatt.find_service(SERVICE.GENERIC_ATTRIBUTE), null)
  const hid = gatt.find_service(SERVICE.HID)
  assert.equal(hid.characteristics.length, 9)
  assert.ok(gatt.find_service_characteristic(SERVICE.HID, CHAR.REPORT_MAP) !== null)
  const report_input = gatt.find_characteristics(CHAR.REPORT)[0]
  assert.ok(gatt.find_descriptor(report_input, DESC.CCCD) !== null)
  assert.ok(gatt.find_descriptor(report_input, DESC.REPORT_REFERENCE) !== null)
  const battery = gatt.find_service_characteristic(SERVICE.BATTERY, CHAR.BATTERY_LEVEL)
  assert.ok(gatt.find_descriptor(battery, DESC.CCCD) !== null)
  assert.ok(transport.sent.some((pdu) => decode_pdu(pdu).op === ATT_OP.READ_BY_GROUP_TYPE_REQUEST))
  assert.ok(transport.sent.some((pdu) => decode_pdu(pdu).op === ATT_OP.FIND_INFORMATION_REQUEST))
})
await test('GATT reads long values, writes short/long/command and maps ATT errors', async () => {
  const { fixture, transport, gatt } = await setup_client()
  await gatt.exchange_mtu(247)
  assert.equal(gatt.mtu, 23)
  const discovered = await gatt.discover_all()
  assert.ok(!(discovered instanceof Error), discovered?.message)
  const report_map = await gatt.read(gatt.find_service_characteristic(SERVICE.HID, CHAR.REPORT_MAP).value_handle)
  assert.ok(!(report_map instanceof Error), report_map?.message)
  assert.equal(report_map.length, REPORT_MAP.length)
  assert.deepEqual(report_map, REPORT_MAP)
  assert.ok(transport.sent.some((pdu) => decode_pdu(pdu).op === ATT_OP.READ_BLOB_REQUEST))

  const name = await gatt.read(fixture.handles.device_name)
  assert.equal(new TextDecoder().decode(name), 'DomKbd')
  const short_written = await gatt.write(fixture.handles.protocol_mode, bytes(1))
  assert.equal(short_written, null)
  assert.deepEqual(fixture.value_of(fixture.handles.protocol_mode), bytes(1))

  const payload = Uint8Array.from({ length: 50 }, (_, index) => index)
  const long_written = await gatt.write(fixture.handles.report_output, payload)
  assert.equal(long_written, null)
  assert.deepEqual(fixture.value_of(fixture.handles.report_output), payload)
  assert.ok(transport.sent.some((pdu) => decode_pdu(pdu).op === ATT_OP.PREPARE_WRITE_REQUEST))
  assert.ok(transport.sent.some((pdu) => decode_pdu(pdu).op === ATT_OP.EXECUTE_WRITE_REQUEST))

  const commanded = await gatt.write(fixture.handles.protocol_mode, bytes(0), { mode: 'command' })
  assert.equal(commanded, null)
  assert.deepEqual(fixture.value_of(fixture.handles.protocol_mode), bytes(0))
  assert.equal(transport.commands.length, 1)

  const denied = await gatt.write(fixture.handles.report_input, bytes(1))
  assert.ok(denied instanceof Error)
  assert.equal(denied.att_error, ATT_ERROR.WRITE_NOT_PERMITTED)
  const missing = await gatt.read(0xffff)
  assert.ok(missing instanceof Error)
  assert.equal(missing.att_error, ATT_ERROR.INVALID_HANDLE)
})
await test('GATT subscribes with CCCD, confirms indications and resubscribes after reconnect', async () => {
  const fixture = create_fixture()
  const { transport, gatt } = await setup_client(fixture)
  await gatt.exchange_mtu(247)
  await gatt.discover_all()
  const battery = gatt.find_service_characteristic(SERVICE.BATTERY, CHAR.BATTERY_LEVEL)
  const levels = []
  const cccd = await gatt.subscribe(battery, (value) => levels.push(value[0]))
  assert.equal(typeof cccd, 'number')
  assert.deepEqual(fixture.value_of(cccd), bytes(1, 0))
  const notified = await gatt.handle_pdu(decode_pdu(encode_handle_value_notification(battery.value_handle, bytes(55))))
  assert.equal(notified, null)
  assert.deepEqual(levels, [55])
  assert.equal(transport.commands.filter((pdu) => decode_pdu(pdu).op === ATT_OP.HANDLE_VALUE_CONFIRMATION).length, 0)

  const indication_char = gatt.find_characteristic(INDICATE_UUID)
  const indications = []
  const indication_cccd = await gatt.subscribe(indication_char, (value) => indications.push(value[0]), {
    indicate: true,
  })
  assert.deepEqual(fixture.value_of(indication_cccd), bytes(2, 0))
  const confirmed = await gatt.handle_pdu(
    decode_pdu(encode_handle_value_indication(indication_char.value_handle, bytes(66))),
  )
  assert.equal(confirmed, null)
  assert.deepEqual(indications, [66])
  const confirms = transport.commands.filter((pdu) => decode_pdu(pdu).op === ATT_OP.HANDLE_VALUE_CONFIRMATION)
  assert.equal(confirms.length, 1)
  assert.deepEqual(confirms[0], encode_handle_value_confirmation())

  gatt.reset_mtu()
  assert.equal(gatt.mtu, 23)
  assert.equal(await gatt.exchange_mtu(247), 23)
  fixture.attributes.get(cccd).value = bytes(0, 0)
  fixture.attributes.get(indication_cccd).value = bytes(0, 0)
  assert.equal(await gatt.resubscribe(), null)
  assert.deepEqual(fixture.value_of(cccd), bytes(1, 0))
  assert.deepEqual(fixture.value_of(indication_cccd), bytes(2, 0))
})
await test('HOGP setup reads the report map, wires UHID reports and reports battery', async () => {
  const fixture = create_fixture()
  const { transport, gatt } = await setup_client(fixture)
  await gatt.exchange_mtu(247)
  await gatt.discover_all()
  const native = create_fake_uhid_native()
  const uhid = create_uhid_bridge({ native })
  const batteries = []
  const session = await setup_hogp({
    gatt,
    uhid,
    record: { name: 'Keyboard', address: 'AA:BB:CC:DD:EE:FF' },
    on_battery: (level) => batteries.push(level),
  })
  assert.ok(!(session instanceof Error), session?.message)
  assert.equal(session.name, 'Keyboard')
  assert.equal(session.vendor, 0x046d)
  assert.equal(session.product, 0xc52b)
  assert.equal(session.protocol_mode, 1)
  assert.equal(session.report_map_info.uses_report_ids, true)
  assert.deepEqual(session.report_map_info.reports.map((report) => [report.id, report.type, report.byte_size]), [
    [1, 1, 8],
    [1, 2, 4],
    [2, 3, 2],
  ])
  assert.equal(session.hid_information.bcd_hid, 0x0111)
  assert.equal(session.hid_information.remote_wake, false)
  assert.equal(session.hid_information.normally_connectable, true)
  assert.equal(session.device_info.manufacturer, 'Acme')
  assert.equal(session.device_info.model, 'KBD-1')
  assert.deepEqual(batteries, [87])
  assert.equal(session.battery, 87)

  const created = native.calls.find((entry) => entry.name === 'uhid_create')
  assert.ok(created !== undefined)
  assert.equal(created.fd, 42)
  assert.deepEqual(created.descriptor, REPORT_MAP)
  assert.equal(created.options.name, 'Keyboard')
  assert.equal(created.options.vendor, 0x046d)
  assert.equal(created.options.product, 0xc52b)
  assert.equal(created.options.bus, 5)
  assert.deepEqual(fixture.value_of(fixture.handles.report_input_cccd), bytes(1, 0))
  assert.deepEqual(fixture.value_of(fixture.handles.battery_cccd), bytes(1, 0))
  const boot_keyboard = fixture.characteristics.find((entry) => same_uuid(entry.uuid, CHAR.BOOT_KEYBOARD_INPUT_REPORT))
  const boot_mouse = fixture.characteristics.find((entry) => same_uuid(entry.uuid, CHAR.BOOT_MOUSE_INPUT_REPORT))
  assert.deepEqual(fixture.value_of(boot_keyboard.descriptors[0].handle), bytes(1, 0))
  assert.deepEqual(fixture.value_of(boot_mouse.descriptors[0].handle), bytes(1, 0))

  await gatt.handle_pdu(decode_pdu(encode_handle_value_notification(fixture.handles.report_input, bytes(1, 2, 3))))
  const sent = native.calls.filter((entry) => entry.name === 'uhid_send')
  assert.equal(sent.length, 1)
  assert.equal(sent[0].kind, DXBT.UHID_KIND_INPUT)
  assert.equal(sent[0].report_id, 1)
  assert.deepEqual(sent[0].data, bytes(1, 2, 3))

  await gatt.handle_pdu(decode_pdu(encode_handle_value_notification(fixture.handles.battery_level, bytes(64))))
  assert.deepEqual(batteries, [87, 64])
  assert.equal(session.battery, 64)

  const output = await session.write_output(1, bytes(0xaa, 0x55, 0x11, 0x22))
  assert.equal(output, null)
  assert.deepEqual(fixture.value_of(fixture.handles.report_output), bytes(0xaa, 0x55, 0x11, 0x22))
  const feature = await session.read_feature(2)
  assert.ok(!(feature instanceof Error), feature?.message)
  assert.deepEqual(feature, bytes(0, 0))
})
