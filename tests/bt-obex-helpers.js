import { assert, test } from 'test:runner'
import {
  create_obex_client,
  create_obex_service,
  decode_packet,
  encode_header,
  encode_request,
  encode_response,
  header_value,
  OBEX_HEADER,
  OBEX_OP,
  OBEX_RESPONSE,
  OBEX_SETPATH,
  OBEX_UUIDS,
} from '../src/bt/obex/index.js'
import {
  BLUEZ_NAME,
  ERROR,
  OBEX_AGENT_MANAGER_IFACE,
  OBEX_CLIENT_IFACE,
  OBEX_SERVICE,
  OBEX_SESSION_IFACE,
  OBEX_TRANSFER_IFACE,
  OBJECT_MANAGER,
  PROPERTIES,
} from '../src/bt/dbus/names.js'
import { create_memory_channel_pair } from '../src/bt/profiles/l2cap.js'
import { create_service } from '../src/bt/service.js'
import { load_config } from '../src/bt/config.js'
import { create_rfkill } from '../src/bt/rfkill.js'
import { MGMT_EV, parse_bdaddr, SETTINGS } from '../src/bt/mgmt/events.js'
import { MGMT_OP } from '../src/bt/mgmt/ops.js'
import { decode_header } from '../src/bt/mgmt/codec.js'

export const enc = new TextEncoder()
export const dec = new TextDecoder()
export const v = (signature, value) => ({ signature, value })
export const variants = (entries) => new Map(Object.entries(entries))
export const ADDRESS = '11:22:33:44:55:66'
export const TARGET = Uint8Array.from({ length: 16 }, (_, index) => index + 1)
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
export const reply_bytes = (text) => enc.encode(text)

export const matches = (rule, message) => {
  if (rule.type !== undefined && rule.type !== message.type) return false
  if (rule.path !== undefined && rule.path !== message.path) return false
  if (rule.interface !== undefined && rule.interface !== message.interface) return false
  if (rule.member !== undefined && rule.member !== message.member) return false
  return true
}

export const create_bus = () => {
  const sent = []
  const names = []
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
    names,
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
    request_name(name, flags) {
      names.push({ name, flags })
      return { code: 1 }
    },
    release_name(name) {
      names.push({ name, released: true })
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

export const create_obex_peer = (files = new Map()) => {
  const [client_channel, peer_channel] = create_memory_channel_pair()
  const requests = []
  const stored = new Map(files)
  let buffer = new Uint8Array(0)
  const handle = (frame) => {
    const packet = decode_packet(frame, { request: true })
    requests.push(packet)
    if (packet.opcode === OBEX_OP.CONNECT) {
      void peer_channel.send(encode_response({
        code: OBEX_RESPONSE.OK,
        connect: true,
        headers: [{ id: OBEX_HEADER.CONNECTION_ID, value: 0x22 }],
      }))
    } else if (packet.opcode === OBEX_OP.SETPATH || packet.opcode === OBEX_OP.DISCONNECT) {
      void peer_channel.send(encode_response({ code: OBEX_RESPONSE.OK }))
    } else if (packet.opcode === OBEX_OP.PUT) {
      const name = header_value(packet, OBEX_HEADER.NAME)
      const body = header_value(packet, OBEX_HEADER.BODY) ?? header_value(packet, OBEX_HEADER.END_OF_BODY)
      if (typeof name === 'string' && body instanceof Uint8Array) stored.set(name, body.slice())
      void peer_channel.send(encode_response({ code: OBEX_RESPONSE.OK }))
    } else if (packet.opcode === OBEX_OP.GET) {
      const name = header_value(packet, OBEX_HEADER.NAME)
      const body = stored.get(name)
      if (body === undefined) {
        void peer_channel.send(encode_response({ code: OBEX_RESPONSE.NOT_FOUND }))
      } else {
        void peer_channel.send(encode_response({
          code: OBEX_RESPONSE.OK,
          headers: [
            { id: OBEX_HEADER.END_OF_BODY, value: body },
            { id: OBEX_HEADER.LENGTH, value: body.length },
          ],
        }))
      }
    } else {
      void peer_channel.send(encode_response({ code: OBEX_RESPONSE.NOT_IMPLEMENTED }))
    }
  }
  peer_channel.on_data((chunk) => {
    buffer = concat([buffer, chunk])
    while (buffer.length >= 3) {
      const total = (buffer[1] << 8) | buffer[2]
      if (buffer.length < total) return
      const frame = buffer.slice(0, total)
      buffer = buffer.slice(total)
      handle(frame)
    }
  })
  return { channel: client_channel, requests, stored }
}

export const create_fake_mgmt = () => {
  const info = new Uint8Array(280)
  info.set(parse_bdaddr('BC:76:70:1A:2B:3C'), 0)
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
      if (header.opcode === MGMT_OP.READ_INDEX_LIST) return reply(header.opcode, header.index, Uint8Array.of(0, 0))
      if (header.opcode === MGMT_OP.READ_INFO) return reply(header.opcode, header.index, info)
      return reply(header.opcode, header.index)
    },
  }
}
