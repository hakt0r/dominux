import { test, assert } from 'test:runner'
import { DXBT } from '../src/backend/bt.js'
import {
  ATT_ERROR, ATT_OP, decode_pdu, encode_error_response, encode_execute_write_response,
  encode_exchange_mtu_response, encode_find_by_type_value_response, encode_find_information_response,
  encode_handle_value_confirmation, encode_handle_value_indication, encode_handle_value_notification,
  encode_prepare_write_response, encode_read_blob_response, encode_read_by_group_type_response,
  encode_read_by_type_response, encode_read_response, encode_write_response, encode_uuid_width,
  read_u16le, u16le,
} from '../src/bt/profiles/att/index.js'
import { create_gatt_client } from '../src/bt/profiles/gatt/client.js'
import { GATT_CHARACTERISTIC as CHAR, GATT_DESCRIPTOR as DESC, GATT_PROPERTIES as PROP, GATT_SERVICE as SERVICE } from '../src/bt/profiles/gatt/constants.js'
import { normalize_gatt_uuid, same_uuid } from '../src/bt/profiles/gatt/uuid.js'
import { create_hogp_host, is_hogp_device, setup_hogp } from '../src/bt/profiles/hogp/index.js'
import { parse_report_map } from '../src/bt/profiles/hogp/report_map.js'
import { create_uhid_bridge } from '../src/bt/profiles/hogp/uhid.js'
import { create_service } from '../src/bt/service.js'
import { create_rfkill } from '../src/bt/rfkill.js'
import { decode_header } from '../src/bt/mgmt/codec.js'
import { MGMT_EV, SETTINGS, parse_bdaddr } from '../src/bt/mgmt/events.js'
import { MGMT_OP } from '../src/bt/mgmt/ops.js'
import { BATTERY_IFACE, BLUEZ_NAME, DEVICE_IFACE } from '../src/bt/dbus/names.js'

const REPORT_MAP = Uint8Array.of(
  0x05, 0x01, 0x09, 0x06, 0xa1, 0x01, 0x85, 0x01, 0x75, 0x08, 0x95, 0x08,
  0x05, 0x07, 0x19, 0x00, 0x29, 0xff, 0x81, 0x02, 0x95, 0x04, 0x91, 0x02,
  0x85, 0x02, 0x95, 0x02, 0xb1, 0x02, 0xc0,
)
const PNP_ID = Uint8Array.of(0x01, 0x6d, 0x04, 0x2b, 0xc5, 0x00, 0x01)
const INDICATE_UUID = 0x2a9d
const EMPTY = new Uint8Array(0)
const enc = new TextEncoder()

const bytes = (...values) => Uint8Array.from(values)
const body = (value) => value instanceof Uint8Array ? value : Uint8Array.from(value)
const err = (op, handle, code) => encode_error_response(op, handle, code)
const concat = (parts) => {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

const create_fixture = ({ mtu = 23 } = {}) => {
  const attributes = new Map()
  const services = []
  const characteristics = []
  let next_handle = 1
  const set_attribute = (handle, uuid, value, options = {}) => {
    attributes.set(handle, {
      uuid: normalize_gatt_uuid(uuid),
      value: value.slice(),
      readable: options.readable !== false,
      writable: options.writable === true,
    })
  }
  const add_service = (uuid, chars) => {
    const start_handle = next_handle
    next_handle += 1
    const service_chars = []
    for (const char of chars) {
      const declaration_handle = next_handle
      next_handle += 1
      const value_handle = next_handle
      next_handle += 1
      const properties = char.properties ?? 0
      const writable = (properties & (PROP.WRITE | PROP.WRITE_WITHOUT_RESPONSE)) !== 0
      set_attribute(value_handle, char.uuid, char.value ?? EMPTY, {
        readable: (properties & PROP.READ) !== 0 || char.readable === true,
        writable,
      })
      const descriptors = []
      for (const descriptor of char.descriptors ?? []) {
        const handle = next_handle
        next_handle += 1
        set_attribute(handle, descriptor.uuid, descriptor.value ?? EMPTY, {
          readable: true,
          writable: descriptor.writable === true,
        })
        descriptors.push({ handle, uuid: normalize_gatt_uuid(descriptor.uuid) })
      }
      const entry = {
        declaration_handle,
        value_handle,
        uuid: normalize_gatt_uuid(char.uuid),
        properties,
        descriptors,
        end_handle: value_handle,
      }
      characteristics.push(entry)
      service_chars.push(entry)
    }
    const end_handle = next_handle - 1
    for (let index = 0; index < service_chars.length; index += 1) {
      const next = service_chars[index + 1]
      service_chars[index].end_handle = next === undefined ? end_handle : next.declaration_handle - 1
    }
    services.push({ uuid: normalize_gatt_uuid(uuid), start_handle, end_handle })
  }
  add_service(SERVICE.GENERIC_ACCESS, [
    { uuid: CHAR.DEVICE_NAME, properties: PROP.READ, value: enc.encode('DomKbd') },
  ])
  add_service(SERVICE.DEVICE_INFORMATION, [
    { uuid: CHAR.MANUFACTURER_NAME, properties: PROP.READ, value: enc.encode('Acme') },
    { uuid: CHAR.MODEL_NUMBER, properties: PROP.READ, value: enc.encode('KBD-1') },
    { uuid: CHAR.PNP_ID, properties: PROP.READ, value: PNP_ID },
  ])
  add_service(SERVICE.BATTERY, [
    {
      uuid: CHAR.BATTERY_LEVEL,
      properties: PROP.READ | PROP.NOTIFY,
      value: bytes(87),
      descriptors: [{ uuid: DESC.CCCD, value: bytes(0, 0), writable: true }],
    },
  ])
  add_service(SERVICE.HID, [
    { uuid: CHAR.HID_INFORMATION, properties: PROP.READ, value: bytes(0x11, 0x01, 0x00, 0x02) },
    { uuid: CHAR.REPORT_MAP, properties: PROP.READ, value: REPORT_MAP },
    { uuid: CHAR.PROTOCOL_MODE, properties: PROP.READ | PROP.WRITE, value: bytes(1) },
    {
      uuid: CHAR.REPORT,
      properties: PROP.READ | PROP.NOTIFY,
      value: bytes(0),
      descriptors: [
        { uuid: DESC.REPORT_REFERENCE, value: bytes(1, 1) },
        { uuid: DESC.CCCD, value: bytes(0, 0), writable: true },
      ],
    },
    {
      uuid: CHAR.REPORT,
      properties: PROP.READ | PROP.WRITE,
      value: bytes(0, 0, 0, 0),
      descriptors: [{ uuid: DESC.REPORT_REFERENCE, value: bytes(1, 2) }],
    },
    {
      uuid: CHAR.REPORT,
      properties: PROP.READ | PROP.WRITE,
      value: bytes(0, 0),
      descriptors: [{ uuid: DESC.REPORT_REFERENCE, value: bytes(2, 3) }],
    },
    {
      uuid: CHAR.BOOT_KEYBOARD_INPUT_REPORT,
      properties: PROP.READ | PROP.NOTIFY,
      value: new Uint8Array(8),
      descriptors: [{ uuid: DESC.CCCD, value: bytes(0, 0), writable: true }],
    },
    {
      uuid: CHAR.BOOT_MOUSE_INPUT_REPORT,
      properties: PROP.READ | PROP.NOTIFY,
      value: bytes(0, 0, 0),
      descriptors: [{ uuid: DESC.CCCD, value: bytes(0, 0), writable: true }],
    },
    {
      uuid: INDICATE_UUID,
      properties: PROP.READ | PROP.INDICATE,
      value: bytes(0),
      descriptors: [{ uuid: DESC.CCCD, value: bytes(0, 0), writable: true }],
    },
  ])
  const handles = {
    battery_level: characteristics.find((entry) => same_uuid(entry.uuid, CHAR.BATTERY_LEVEL)).value_handle,
    battery_cccd: characteristics.find((entry) => same_uuid(entry.uuid, CHAR.BATTERY_LEVEL)).descriptors[0].handle,
    protocol_mode: characteristics.find((entry) => same_uuid(entry.uuid, CHAR.PROTOCOL_MODE)).value_handle,
    report_input: characteristics.filter((entry) => same_uuid(entry.uuid, CHAR.REPORT))[0].value_handle,
    report_input_cccd: characteristics.filter((entry) => same_uuid(entry.uuid, CHAR.REPORT))[0].descriptors[1].handle,
    report_output: characteristics.filter((entry) => same_uuid(entry.uuid, CHAR.REPORT))[1].value_handle,
    report_feature: characteristics.filter((entry) => same_uuid(entry.uuid, CHAR.REPORT))[2].value_handle,
    boot_keyboard: characteristics.find((entry) => same_uuid(entry.uuid, CHAR.BOOT_KEYBOARD_INPUT_REPORT)).value_handle,
    boot_mouse: characteristics.find((entry) => same_uuid(entry.uuid, CHAR.BOOT_MOUSE_INPUT_REPORT)).value_handle,
    device_name: characteristics.find((entry) => same_uuid(entry.uuid, CHAR.DEVICE_NAME)).value_handle,
    indicate: characteristics.find((entry) => same_uuid(entry.uuid, INDICATE_UUID)).value_handle,
  }
  const find_attributes = (start, end) =>
    [...attributes.entries()]
      .filter(([handle]) => handle >= start && handle <= end)
      .sort(([left], [right]) => left - right)
      .map(([handle, entry]) => ({ handle, uuid: entry.uuid }))

  const handle = (input) => {
    const pdu = decode_pdu(input)
    if (pdu instanceof Error) return err(0, 0, ATT_ERROR.INVALID_PDU)
    const limit = mtu - 1
    switch (pdu.op) {
      case ATT_OP.EXCHANGE_MTU_REQUEST:
        return encode_exchange_mtu_response(Math.min(mtu, pdu.mtu))
      case ATT_OP.READ_BY_GROUP_TYPE_REQUEST: {
        if (!same_uuid(pdu.uuid, 0x2800) && !same_uuid(pdu.uuid, 0x2801)) {
          return err(pdu.op, 0, ATT_ERROR.ATTRIBUTE_NOT_FOUND)
        }
        const entries = services
          .filter((service) => service.start_handle >= pdu.start_handle && service.start_handle <= pdu.end_handle)
          .map((service) => ({
            handle: service.start_handle,
            value: concat([u16le(service.start_handle), u16le(service.end_handle), encode_uuid_width(service.uuid, 2)]),
          }))
        if (entries.length === 0) return err(pdu.op, pdu.start_handle, ATT_ERROR.ATTRIBUTE_NOT_FOUND)
        const entry_size = entries[0].value.length + 2
        const take = Math.max(1, Math.floor((mtu - 2) / entry_size))
        return encode_read_by_group_type_response(entry_size, entries.slice(0, take))
      }
      case ATT_OP.READ_BY_TYPE_REQUEST: {
        if (!same_uuid(pdu.uuids[0], 0x2803)) return err(pdu.op, pdu.start_handle, ATT_ERROR.ATTRIBUTE_NOT_FOUND)
        const entries = characteristics
          .filter((entry) => entry.declaration_handle >= pdu.start_handle && entry.declaration_handle <= pdu.end_handle)
          .sort((left, right) => left.declaration_handle - right.declaration_handle)
          .map((entry) => ({
            handle: entry.declaration_handle,
            value: concat([
              Uint8Array.of(entry.properties),
              u16le(entry.value_handle),
              encode_uuid_width(entry.uuid, 2),
            ]),
          }))
        if (entries.length === 0) return err(pdu.op, pdu.start_handle, ATT_ERROR.ATTRIBUTE_NOT_FOUND)
        const entry_size = entries[0].value.length + 2
        const take = Math.max(1, Math.floor((mtu - 2) / entry_size))
        return encode_read_by_type_response(entry_size, entries.slice(0, take))
      }
      case ATT_OP.FIND_INFORMATION_REQUEST: {
        const entries = find_attributes(pdu.start_handle, pdu.end_handle)
        if (entries.length === 0) return err(pdu.op, pdu.start_handle, ATT_ERROR.ATTRIBUTE_NOT_FOUND)
        const take = Math.max(1, Math.floor((mtu - 2) / 4))
        return encode_find_information_response(entries.slice(0, take))
      }
      case ATT_OP.READ_REQUEST: {
        const entry = attributes.get(pdu.handle)
        if (entry === undefined) return err(pdu.op, pdu.handle, ATT_ERROR.INVALID_HANDLE)
        if (!entry.readable) return err(pdu.op, pdu.handle, ATT_ERROR.READ_NOT_PERMITTED)
        return encode_read_response(entry.value.slice(0, limit))
      }
      case ATT_OP.READ_BLOB_REQUEST: {
        const entry = attributes.get(pdu.handle)
        if (entry === undefined) return err(pdu.op, pdu.handle, ATT_ERROR.INVALID_HANDLE)
        if (!entry.readable) return err(pdu.op, pdu.handle, ATT_ERROR.READ_NOT_PERMITTED)
        if (pdu.offset >= entry.value.length) return err(pdu.op, pdu.handle, ATT_ERROR.INVALID_OFFSET)
        return encode_read_blob_response(entry.value.slice(pdu.offset, pdu.offset + limit))
      }
      case ATT_OP.WRITE_REQUEST:
      case ATT_OP.WRITE_COMMAND: {
        const entry = attributes.get(pdu.handle)
        if (entry === undefined) return err(pdu.op, pdu.handle, ATT_ERROR.INVALID_HANDLE)
        if (!entry.writable) return err(pdu.op, pdu.handle, ATT_ERROR.WRITE_NOT_PERMITTED)
        entry.value = pdu.value.slice()
        return pdu.op === ATT_OP.WRITE_REQUEST ? encode_write_response() : null
      }
      case ATT_OP.PREPARE_WRITE_REQUEST: {
        const entry = attributes.get(pdu.handle)
        if (entry === undefined) return err(pdu.op, pdu.handle, ATT_ERROR.INVALID_HANDLE)
        if (!entry.writable) return err(pdu.op, pdu.handle, ATT_ERROR.WRITE_NOT_PERMITTED)
        queue.push({ handle: pdu.handle, offset: pdu.offset, value: pdu.value.slice() })
        return encode_prepare_write_response(pdu.handle, pdu.offset, pdu.value)
      }
      case ATT_OP.EXECUTE_WRITE_REQUEST: {
        if (pdu.flags === 1) {
          for (const item of queue) {
            const entry = attributes.get(item.handle)
            const size = Math.max(entry.value.length, item.offset + item.value.length)
            const next = new Uint8Array(size)
            next.set(entry.value, 0)
            next.set(item.value, item.offset)
            entry.value = next
          }
        }
        queue.length = 0
        return encode_execute_write_response()
      }
      default:
        return err(pdu.op, 0, ATT_ERROR.REQUEST_NOT_SUPPORTED)
    }
  }
  const queue = []
  return {
    mtu,
    attributes,
    services,
    characteristics,
    handles,
    history: [],
    queue,
    handle,
    value_of: (handle) => attributes.get(handle)?.value ?? null,
    next_handle: () => next_handle,
  }
}

const create_transport = (fixture) => {
  const sent = []
  const commands = []
  return {
    sent,
    commands,
    async request(bytes) {
      sent.push(bytes.slice())
      return fixture.handle(bytes)
    },
    async send(bytes) {
      commands.push(bytes.slice())
      const result = fixture.handle(bytes)
      return result instanceof Error ? result : null
    },
  }
}

const setup_client = async (fixture = create_fixture()) => {
  const transport = create_transport(fixture)
  const gatt = create_gatt_client({ request: transport.request, send: transport.send })
  return { fixture, transport, gatt }
}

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
  const indication_cccd = await gatt.subscribe(indication_char, (value) => indications.push(value[0]), { indicate: true })
  assert.deepEqual(fixture.value_of(indication_cccd), bytes(2, 0))
  const confirmed = await gatt.handle_pdu(decode_pdu(encode_handle_value_indication(indication_char.value_handle, bytes(66))))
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

const create_fake_uhid_native = ({ available = true } = {}) => {
  const calls = []
  const native = {
    calls,
    async uhid_open() {
      calls.push({ name: 'uhid_open' })
      if (!available) {
        const error = new Error('no uhid')
        error.code = DXBT.NO_DEVICE
        return error
      }
      return 42
    },
    async uhid_create(fd, descriptor, options) {
      calls.push({ name: 'uhid_create', fd, descriptor: descriptor.slice(), options })
      return null
    },
    async uhid_send(fd, kind, report_id, data) {
      calls.push({ name: 'uhid_send', fd, kind, report_id, data: data.slice() })
      return null
    },
    async uhid_close(fd) {
      calls.push({ name: 'uhid_close', fd })
      return null
    },
    async uhid_destroy(fd) {
      calls.push({ name: 'uhid_destroy', fd })
      return null
    },
  }
  return native
}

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

const create_att_socket_native = ({ fixture = create_fixture(), uhid = true, fragment = false } = {}) => {
  const calls = []
  const queues = new Map()
  const servers = new Map()
  let next_fd = 200
  const native = {
    calls,
    fixture,
    queue_for: (fd, pdu) => {
      const chunks = fragment
        ? [pdu.slice(0, 2), pdu.slice(2, 5), pdu.slice(5)].filter((chunk) => chunk.length > 0)
        : [pdu]
      queues.set(fd, [...(queues.get(fd) ?? []), ...chunks])
    },
    async sock_open(proto) {
      const fd = next_fd
      next_fd += 1
      calls.push({ name: 'sock_open', proto, fd })
      servers.set(fd, fixture)
      return fd
    },
    async set_security(fd, level) {
      calls.push({ name: 'set_security', fd, level })
      return null
    },
    async l2cap_connect(fd, address, address_type, psm, cid) {
      calls.push({ name: 'l2cap_connect', fd, address, address_type, psm, cid })
      return null
    },
    async send(fd, data) {
      calls.push({ name: 'send', fd, bytes: data.slice() })
      const server = servers.get(fd)
      const response = server.handle(data)
      if (response instanceof Uint8Array) native.queue_for(fd, response)
      return data.length
    },
    async recv(fd, capacity) {
      calls.push({ name: 'recv', fd, capacity })
      const chunks = queues.get(fd) ?? []
      if (chunks.length === 0) {
        const error = new Error('again')
        error.code = DXBT.AGAIN
        return error
      }
      const chunk = chunks.shift()
      if (chunk.length <= capacity) return chunk
      chunks.unshift(chunk.slice(capacity))
      return chunk.slice(0, capacity)
    },
    async close(fd) {
      calls.push({ name: 'close', fd })
      queues.delete(fd)
      return null
    },
    async uhid_open() {
      calls.push({ name: 'uhid_open' })
      if (!uhid) {
        const error = new Error('no uhid')
        error.code = DXBT.NO_DEVICE
        return error
      }
      return 42
    },
    async uhid_create(fd, descriptor, options) {
      calls.push({ name: 'uhid_create', fd, descriptor: descriptor.slice(), options })
      return null
    },
    async uhid_send(fd, kind, report_id, data) {
      calls.push({ name: 'uhid_send', fd, kind, report_id, data: data.slice() })
      return null
    },
    async uhid_destroy(fd) {
      calls.push({ name: 'uhid_destroy', fd })
      return null
    },
    async dispatch() {
      return 0
    },
  }
  return native
}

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
    { fd: connect.fd, address: connect.address, address_type: connect.address_type, psm: connect.psm, cid: connect.cid },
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

const create_bus = () => {
  const sent = []
  const handlers = []
  let serial = 100
  const matches = (rule, message) =>
    (rule.type === undefined || rule.type === message.type) &&
    (rule.path === undefined || rule.path === message.path) &&
    (rule.interface === undefined || rule.interface === message.interface) &&
    (rule.member === undefined || rule.member === message.member)
  const deliver = async (message) => {
    for (const entry of [...handlers]) {
      if (matches(entry.rule, message)) await entry.handler(message)
    }
  }
  return {
    unique_name: ':1.10',
    sent,
    on(rule, handler) {
      const entry = { rule, handler }
      handlers.push(entry)
      return () => {
        const at = handlers.indexOf(entry)
        if (at >= 0) handlers.splice(at, 1)
      }
    },
    send(fields) {
      sent.push(fields)
      return sent.length
    },
    emit(fields) {
      sent.push({ type: 'signal', sender: BLUEZ_NAME, ...fields })
      return sent.length
    },
    async call() {
      return []
    },
    async pump() {
      return 0
    },
    request_name() {
      return { code: 1 }
    },
    release_name() {
      return { code: 1 }
    },
    async close() {},
    async invoke(fields) {
      const my_serial = serial + 1
      serial = my_serial
      const message = {
        type: 'method_call',
        sender: ':1.50',
        path: fields.path,
        interface: fields.interface,
        member: fields.member,
        signature: fields.signature ?? '',
        body: fields.body ?? [],
        serial: my_serial,
      }
      await deliver(message)
      const reply = [...sent].reverse().find((entry) => entry.replySerial === my_serial) ?? null
      return { message, reply }
    },
  }
}

const create_fake_mgmt = () => {
  const frames = []
  const info = new Uint8Array(280)
  info.set(parse_bdaddr('BC:76:70:1A:2B:3C'), 0)
  const view = new DataView(info.buffer)
  info[6] = 0x0b
  view.setUint16(7, 0x000f, true)
  view.setUint32(9, 0x000fffff, true)
  view.setUint32(13, SETTINGS.POWERED | SETTINGS.CONNECTABLE | SETTINGS.BONDABLE | SETTINGS.LE, true)
  info.set(enc.encode('dominux'), 20)
  const reply = (opcode, index, data = EMPTY) =>
    ({ event: MGMT_EV.CMD_COMPLETE, index, opcode, status: 0, error: null, data })
  return {
    frames,
    start: () => true,
    close: () => {},
    tick: () => {},
    async request(frame) {
      const header = decode_header(frame)
      frames.push(header)
      if (header.opcode === MGMT_OP.READ_VERSION) return reply(header.opcode, header.index, Uint8Array.of(0x0b, 0, 0))
      if (header.opcode === MGMT_OP.READ_COMMANDS) return reply(header.opcode, header.index, new Uint8Array(8))
      if (header.opcode === MGMT_OP.READ_INDEX_LIST) {
        return reply(header.opcode, header.index, concat([u16le(1), u16le(0)]))
      }
      if (header.opcode === MGMT_OP.READ_INFO) return reply(header.opcode, header.index, info)
      return reply(header.opcode, header.index)
    },
  }
}

const eir_of = (name) => {
  const ad = (type, data) => Uint8Array.from([data.length + 1, type, ...data])
  return concat([
    ad(0x03, bytes(0x12, 0x18)),
    ad(0x09, enc.encode(name)),
  ])
}

const BLE_DEVICE = 'AA:BB:CC:DD:EE:FF'
const BLE_PATH = '/org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF'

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
    path: BLE_PATH, interface: DEVICE_IFACE, member: 'Connect',
  })
  assert.equal(connected.reply.type, 'method_return')
  await service.tick()
  assert.ok(native.calls.some((entry) => entry.name === 'uhid_create'))
  const battery_added = bus.sent.filter((entry) =>
    entry.type === 'signal' && entry.member === 'InterfacesAdded' && entry.body?.[0] === BLE_PATH)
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
