import { assert, test } from 'test:runner'
import {
  BNEP_CONTROL,
  BNEP_FILTER_RESPONSE,
  BNEP_RESPONSE,
  BNEP_TYPE,
  BNEP_UUID,
  create_pan_manager,
  decode_bnep,
  encode_ethernet,
  encode_filter_rsp,
  encode_filter_set,
  encode_setup_conn_req,
  encode_setup_conn_rsp,
  format_mac,
  is_pan_device,
  parse_mac,
} from '../src/bt/pan/index.js'
import { create_memory_channel_pair } from '../src/bt/profiles/l2cap.js'
import { create_server } from '../src/bt/dbus/server.js'
import {
  ADAPTER_IFACE,
  BLUEZ_NAME,
  ERROR,
  NETWORK_IFACE,
  NETWORK_SERVER_IFACE,
  OBJECT_MANAGER,
  PROPERTIES,
} from '../src/bt/dbus/names.js'
import { create_service } from '../src/bt/service.js'
import { create_rfkill } from '../src/bt/rfkill.js'
import { MGMT_EV, parse_bdaddr, SETTINGS } from '../src/bt/mgmt/events.js'
import { MGMT_OP } from '../src/bt/mgmt/ops.js'
import { decode_header } from '../src/bt/mgmt/codec.js'

export const ADDRESS = '11:22:33:44:55:66'
export const DEVICE_PATH = '/org/bluez/hci0/dev_11_22_33_44_55_66'
export const ADAPTER_PATH = '/org/bluez/hci0'
export const ADAPTER = 'BC:76:70:1A:2B:3C'
export const v = (signature, value) => ({ signature, value })
export const to_hex = (bytes) => [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
export const concat = (parts) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

export const matches = (rule, message) => {
  if (rule.type !== undefined && rule.type !== message.type) return false
  if (rule.path !== undefined && rule.path !== message.path) return false
  if (rule.interface !== undefined && rule.interface !== message.interface) return false
  if (rule.member !== undefined && rule.member !== message.member) return false
  return true
}

export const create_bus = () => {
  const sent = []
  const handlers = []
  let serial = 100
  const deliver = async (message) => {
    for (const entry of [...handlers]) {
      if (!matches(entry.rule, message)) continue
      await entry.handler(message)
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
    async invoke(fields) {
      const my_serial = serial + 1
      serial = my_serial
      const message = {
        type: 'method_call',
        sender: fields.sender ?? ':1.50',
        path: fields.path,
        interface: fields.interface,
        member: fields.member,
        signature: fields.signature ?? '',
        body: fields.body ?? [],
        serial: my_serial,
      }
      await deliver(message)
      return { message, reply: [...sent].reverse().find((entry) => entry.replySerial === my_serial) ?? null }
    },
  }
}

export const create_pan_peer = () => {
  const [pan_channel, peer_channel] = create_memory_channel_pair()
  const received = []
  let buffer = new Uint8Array(0)
  peer_channel.on_data((chunk) => {
    buffer = concat([buffer, chunk])
    for (;;) {
      const packet = decode_bnep(buffer)
      if (packet instanceof Error) break
      if (packet.type === 'control' && packet.control === BNEP_CONTROL.SETUP_CONN_REQ) {
        received.push(packet)
        void peer_channel.send(encode_setup_conn_rsp(BNEP_RESPONSE.SUCCESS))
      }
      buffer = new Uint8Array(0)
      break
    }
  })
  return { channel: pan_channel, peer: peer_channel, received }
}

export const create_fake_mgmt = () => {
  const info = new Uint8Array(280)
  info.set(parse_bdaddr(ADAPTER), 0)
  const view = new DataView(info.buffer)
  info[6] = 0x0b
  view.setUint16(7, 0x000f, true)
  view.setUint32(9, 0x000fffff, true)
  view.setUint32(13, SETTINGS.POWERED | SETTINGS.CONNECTABLE | SETTINGS.BONDABLE, true)
  info.set(new TextEncoder().encode('dominux'), 20)
  const reply = (opcode, index, data = new Uint8Array(0)) => ({
    event: MGMT_EV.CMD_COMPLETE,
    index,
    opcode,
    status: 0,
    error: null,
    data,
  })
  return {
    start: () => true,
    close: () => {},
    tick: () => {},
    async request(frame) {
      const header = decode_header(frame)
      if (header.opcode === MGMT_OP.READ_VERSION) return reply(header.opcode, header.index, Uint8Array.of(0x0b, 0, 0))
      if (header.opcode === MGMT_OP.READ_COMMANDS) return reply(header.opcode, header.index, new Uint8Array(8))
      if (header.opcode === MGMT_OP.READ_INDEX_LIST) {
        return reply(header.opcode, header.index, Uint8Array.of(1, 0, 0, 0))
      }
      if (header.opcode === MGMT_OP.READ_INFO) return reply(header.opcode, header.index, info)
      return reply(header.opcode, header.index)
    },
  }
}

export const pan_eir = () => {
  const ad = (type, ...data) => [data.length + 1, type, ...data]
  const name = ad(0x09, ...new TextEncoder().encode('Phone'))
  const uuid = ad(0x03, 0x15, 0x11, 0x16, 0x11)
  return Uint8Array.from([...name, ...uuid])
}
