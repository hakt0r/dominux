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

export const create_fake_uhid_native = ({ available = true } = {}) => {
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

export const create_att_socket_native = ({ fixture = create_fixture(), uhid = true, fragment = false } = {}) => {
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

export const create_bus = () => {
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

export const create_fake_mgmt = () => {
  const frames = []
  const info = new Uint8Array(280)
  info.set(parse_bdaddr('BC:76:70:1A:2B:3C'), 0)
  const view = new DataView(info.buffer)
  info[6] = 0x0b
  view.setUint16(7, 0x000f, true)
  view.setUint32(9, 0x000fffff, true)
  view.setUint32(13, SETTINGS.POWERED | SETTINGS.CONNECTABLE | SETTINGS.BONDABLE | SETTINGS.LE, true)
  info.set(enc.encode('dominux'), 20)
  const reply = (opcode, index, data = EMPTY) => ({
    event: MGMT_EV.CMD_COMPLETE,
    index,
    opcode,
    status: 0,
    error: null,
    data,
  })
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

export const eir_of = (name) => {
  const ad = (type, data) => Uint8Array.from([data.length + 1, type, ...data])
  return concat([
    ad(0x03, bytes(0x12, 0x18)),
    ad(0x09, enc.encode(name)),
  ])
}

export const BLE_DEVICE = 'AA:BB:CC:DD:EE:FF'
export const BLE_PATH = '/org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF'
