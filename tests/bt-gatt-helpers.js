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

export const REPORT_MAP = Uint8Array.of(
  0x05,
  0x01,
  0x09,
  0x06,
  0xa1,
  0x01,
  0x85,
  0x01,
  0x75,
  0x08,
  0x95,
  0x08,
  0x05,
  0x07,
  0x19,
  0x00,
  0x29,
  0xff,
  0x81,
  0x02,
  0x95,
  0x04,
  0x91,
  0x02,
  0x85,
  0x02,
  0x95,
  0x02,
  0xb1,
  0x02,
  0xc0,
)
export const PNP_ID = Uint8Array.of(0x01, 0x6d, 0x04, 0x2b, 0xc5, 0x00, 0x01)
export const INDICATE_UUID = 0x2a9d
export const EMPTY = new Uint8Array(0)
export const enc = new TextEncoder()

export const bytes = (...values) => Uint8Array.from(values)
export const body = (value) => value instanceof Uint8Array ? value : Uint8Array.from(value)
export const err = (op, handle, code) => encode_error_response(op, handle, code)
export const concat = (parts) => {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

export const create_fixture = ({ mtu = 23 } = {}) => {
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

export const create_transport = (fixture) => {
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

export const setup_client = async (fixture = create_fixture()) => {
  const transport = create_transport(fixture)
  const gatt = create_gatt_client({ request: transport.request, send: transport.send })
  return { fixture, transport, gatt }
}
