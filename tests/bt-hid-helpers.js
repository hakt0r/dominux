import { assert, test } from 'test:runner'
import { DXBT } from '../src/backend/bt.js'
import {
  decode_element,
  decode_pdu,
  encode_attribute_lists,
  encode_continuation,
  encode_pdu,
  SDP_ATTR,
  sdp_bool,
  SDP_PDU,
  sdp_sequence,
  sdp_text,
  sdp_uint,
  SDP_UUID,
  sdp_uuid,
} from '../src/bt/profiles/sdp/index.js'
import { create_hid_host, is_hid_device } from '../src/bt/profiles/hid/index.js'
import { create_service } from '../src/bt/service.js'
import { create_rfkill } from '../src/bt/rfkill.js'
import { decode_header } from '../src/bt/mgmt/codec.js'
import { MGMT_EV, parse_bdaddr, SETTINGS } from '../src/bt/mgmt/events.js'
import { MGMT_OP } from '../src/bt/mgmt/ops.js'
import { BLUEZ_NAME, DEVICE_IFACE, ERROR } from '../src/bt/dbus/names.js'

export const EMPTY = new Uint8Array(0)
export const enc = new TextEncoder()
export const KEYBOARD = 'AA:BB:CC:DD:EE:FF'
export const ADAPTER = 'BC:76:70:1A:2B:3C'
export const KEYBOARD_PATH = '/org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF'
export const REPORT_DESCRIPTOR = Uint8Array.of(
  0x05,
  0x01,
  0x09,
  0x02,
  0xa1,
  0x01,
  0x09,
  0x01,
  0xa1,
  0x00,
  0x05,
  0x09,
  0x19,
  0x01,
  0x29,
  0x03,
  0x15,
  0x00,
  0x25,
  0x01,
  0x95,
  0x03,
  0x75,
  0x01,
  0x81,
  0x02,
  0x95,
  0x01,
  0x75,
  0x05,
  0x81,
  0x01,
  0x05,
  0x01,
  0x09,
  0x30,
  0x09,
  0x31,
  0x15,
  0x81,
  0x25,
  0x7f,
  0x75,
  0x08,
  0x95,
  0x02,
  0x81,
  0x06,
  0xc0,
  0xc0,
)

export const concat = (parts) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}
export const u16be = (value) => Uint8Array.of((value >>> 8) & 0xff, value & 0xff)
export const u16le = (value) => Uint8Array.of(value & 0xff, (value >>> 8) & 0xff)
export const to_hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')

export const hid_attributes = () =>
  new Map([
    [SDP_ATTR.SERVICE_CLASS_ID_LIST, sdp_sequence([sdp_uuid(SDP_UUID.HID)])],
    [
      SDP_ATTR.PROTOCOL_DESCRIPTOR_LIST,
      sdp_sequence([
        sdp_sequence([sdp_uuid(SDP_UUID.L2CAP), sdp_uint(17, 2)]),
        sdp_sequence([sdp_uuid(SDP_UUID.HIDP)]),
      ]),
    ],
    [
      SDP_ATTR.ADDITIONAL_PROTOCOL_DESCRIPTOR_LISTS,
      sdp_sequence([
        sdp_sequence([
          sdp_sequence([sdp_uuid(SDP_UUID.L2CAP), sdp_uint(19, 2)]),
          sdp_sequence([sdp_uuid(SDP_UUID.HIDP)]),
        ]),
      ]),
    ],
    [
      SDP_ATTR.BLUETOOTH_PROFILE_DESCRIPTOR_LIST,
      sdp_sequence([
        sdp_sequence([sdp_uuid(SDP_UUID.HID), sdp_uint(0x0101, 2)]),
      ]),
    ],
    [SDP_ATTR.SERVICE_NAME, sdp_text('Keyboard')],
    [SDP_ATTR.HID_DEVICE_RELEASE_NUMBER, sdp_uint(0x0100, 2)],
    [SDP_ATTR.HID_PARSER_VERSION, sdp_uint(0x0111, 2)],
    [SDP_ATTR.HID_DEVICE_SUBCLASS, sdp_uint(1, 1)],
    [SDP_ATTR.HID_COUNTRY_CODE, sdp_uint(0, 1)],
    [SDP_ATTR.HID_VIRTUAL_CABLE, sdp_bool(true)],
    [SDP_ATTR.HID_RECONNECT_INITIATE, sdp_bool(true)],
    [
      SDP_ATTR.HID_DESCRIPTOR_LIST,
      sdp_sequence([
        sdp_sequence([sdp_uint(0x22, 1), sdp_text(REPORT_DESCRIPTOR)]),
      ]),
    ],
    [SDP_ATTR.HID_PROFILE_VERSION, sdp_uint(0x0101, 2)],
  ])

export const sdp_response = (tid, options = {}) => {
  if (options.error !== undefined) {
    return encode_pdu({
      pdu: SDP_PDU.ERROR_RESPONSE,
      tid,
      params: Uint8Array.of(0, options.error),
    })
  }
  const lists = encode_attribute_lists(options.empty === true ? [] : [hid_attributes()])
  return encode_pdu({
    pdu: SDP_PDU.SERVICE_SEARCH_ATTRIBUTE_RESPONSE,
    tid,
    params: concat([u16be(lists.length), lists, encode_continuation(EMPTY)]),
  })
}

export const create_fake_native = (options = {}) => {
  const calls = []
  const queued = new Map()
  let next_fd = 100
  const state = {
    fail_connect_psm: options.fail_connect_psm ?? null,
    fail_security: options.fail_security === true,
    fail_hidp_add: options.fail_hidp_add === true,
    fragment: options.fragment === true,
    sdp: options.sdp ?? {},
  }

  const enqueue = (fd, bytes) => {
    queued.set(fd, state.fragment ? [bytes.slice(0, 4), bytes.slice(4)] : [bytes])
  }

  const native = {
    calls,
    async sock_open(proto) {
      calls.push({ name: 'sock_open', proto })
      return next_fd++
    },
    async l2cap_connect(fd, address, address_type, psm, cid) {
      calls.push({ name: 'l2cap_connect', fd, address, address_type, psm, cid })
      if (state.fail_connect_psm === psm) return new Error(`connect failed on ${psm}`)
      return null
    },
    async set_security(fd, level) {
      calls.push({ name: 'set_security', fd, level })
      if (state.fail_security) return new Error('security denied')
      return null
    },
    async send(fd, bytes) {
      calls.push({ name: 'send', fd, bytes: bytes.slice() })
      const pdu = decode_pdu(bytes)
      if (pdu instanceof Error) return new Error('bad SDP request')
      if (pdu.pdu === SDP_PDU.SERVICE_SEARCH_ATTRIBUTE_REQUEST) enqueue(fd, sdp_response(pdu.tid, state.sdp))
      return bytes.length
    },
    async recv(fd, capacity) {
      calls.push({ name: 'recv', fd, capacity })
      const chunks = queued.get(fd) ?? []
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
      queued.delete(fd)
      return null
    },
    async hidp_add(ctrl_fd, intr_fd, descriptor, hid_options) {
      calls.push({ name: 'hidp_add', ctrl_fd, intr_fd, descriptor: descriptor.slice(), options: hid_options })
      if (state.fail_hidp_add) return new Error('hidp add failed')
      return null
    },
    async hidp_del(address) {
      calls.push({ name: 'hidp_del', address })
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
  info.set(parse_bdaddr(ADAPTER), 0)
  const view = new DataView(info.buffer)
  info[6] = 0x0b
  view.setUint16(7, 0x000f, true)
  view.setUint32(9, 0x000fffff, true)
  view.setUint32(13, SETTINGS.POWERED | SETTINGS.CONNECTABLE | SETTINGS.BONDABLE, true)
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
  return concat([ad(0x03, Uint8Array.of(0x24, 0x11)), ad(0x09, enc.encode(name))])
}

export const setup_service = async ({ native = null, connect_device = null } = {}) => {
  const bus = create_bus()
  const client = create_fake_mgmt()
  const now = () => 1000
  const service = create_service({
    bus,
    client,
    store: null,
    now,
    native,
    connect_device,
    rfkill: create_rfkill({ read: () => [], now }),
  })
  assert.equal(await service.start(), true)
  await service.tick()
  service.handle_event({
    event: MGMT_EV.DEVICE_FOUND,
    index: 0,
    address: KEYBOARD,
    address_type: 0,
    rssi: -42,
    flags: 0,
    eir: eir_of('Keyboard'),
  })
  await service.tick()
  return { bus, client, service }
}
