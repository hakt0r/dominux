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

export const ADAPTER = 'BC:76:70:1A:2B:3C'
export const HEADSET = '11:22:33:44:55:66'
export const KEYBOARD = 'AA:BB:CC:DD:EE:FF'
export const PHONE = '33:44:55:66:77:88'
export const HEADSET_PATH = '/org/bluez/hci0/dev_11_22_33_44_55_66'
export const ADAPTER_PATH = '/org/bluez/hci0'
export const A2DP = '0000110b-0000-1000-8000-00805f9b34fb'
export const HR = '0000180d-0000-1000-8000-00805f9b34fb'
export const v = (signature, value) => ({ signature, value })
export const settle = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 0)
  })
export const enc = new TextEncoder()
export const concat = (parts) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}
export const u16le = (value) => Uint8Array.of(value & 0xff, (value >> 8) & 0xff)
export const u32le = (value) =>
  Uint8Array.of(value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, (value >> 24) & 0xff)
export const addr_info = (address, type = 0) => Uint8Array.from([...parse_bdaddr(address), type])
export const key_bytes = (base = 0) => Uint8Array.from({ length: 16 }, (_, index) => (base + index) & 0xff)

export const ad = (type, ...data) => [data.length + 1, type, ...data]
export const eir = (...parts) => Uint8Array.from(parts.flat())
export const name_ad = (name) => ad(0x09, ...enc.encode(name))
export const class_ad = (cod) => ad(0x0d, cod & 0xff, (cod >> 8) & 0xff, (cod >> 16) & 0xff)
export const uuid16_ad = (value) => ad(0x03, value & 0xff, (value >> 8) & 0xff)
export const tx_ad = (value) => ad(0x0a, value & 0xff)
export const flags_ad = (value) => ad(0x01, value)

export const matches = (rule, message) => {
  if (rule.type !== undefined && rule.type !== message.type) return false
  if (rule.path !== undefined && rule.path !== message.path) return false
  if (rule.interface !== undefined && rule.interface !== message.interface) return false
  if (rule.member !== undefined && rule.member !== message.member) return false
  if (rule.sender !== undefined && rule.sender !== message.sender) return false
  return true
}

export const create_bus = (options = {}) => {
  const sent = []
  const calls = []
  const names = []
  const handlers = []
  let serial = 100
  let call_response = options.on_call ?? (() => [])
  const deliver = async (message) => {
    for (const entry of [...handlers]) {
      if (!matches(entry.rule, message)) continue
      await entry.handler(message)
    }
  }
  return {
    unique_name: ':1.10',
    sent,
    calls,
    names,
    set_call_response(fn) {
      call_response = fn
    },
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
    async call(request) {
      calls.push(request)
      const result = await call_response(request)
      return result instanceof Error ? result : result ?? []
    },
    async pump() {
      return 0
    },
    request_name(name, flags) {
      names.push({ name, flags })
      return options.owner_code ?? { code: 1 }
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
      const reply = [...sent].reverse().find((entry) => entry.replySerial === my_serial) ?? null
      return { message, reply }
    },
    async signal(fields) {
      await deliver({
        type: 'signal',
        sender: fields.sender ?? ':1.1',
        path: fields.path,
        interface: fields.interface,
        member: fields.member,
        signature: fields.signature ?? '',
        body: fields.body ?? [],
        serial: 1,
      })
    },
  }
}

export const info_payload = (info) => {
  const out = new Uint8Array(280)
  out.set(parse_bdaddr(info.address), 0)
  const view = new DataView(out.buffer)
  out[6] = info.version ?? 0x0b
  view.setUint16(7, info.manufacturer ?? 0x000f, true)
  view.setUint32(9, info.supported_settings ?? 0x000fffff, true)
  view.setUint32(13, info.current_settings ?? 0, true)
  const cod = info.device_class ?? 0x00010c
  out[17] = cod & 0xff
  out[18] = (cod >> 8) & 0xff
  out[19] = (cod >> 16) & 0xff
  out.set(enc.encode(info.name ?? 'dominux').slice(0, 248), 20)
  out.set(enc.encode(info.short_name ?? 'dom').slice(0, 10), 269)
  return out
}

export const index_list_payload = (indexes) => concat([u16le(indexes.length), ...indexes.map(u16le)])

export const create_mgmt = (options = {}) => {
  const frames = []
  const handlers = []
  const state = {
    info: {
      address: ADAPTER,
      name: 'dominux',
      version: 0x0b,
      manufacturer: 0x000f,
      device_class: 0x00010c,
      current_settings: SETTINGS.POWERED | SETTINGS.CONNECTABLE | SETTINGS.BONDABLE | SETTINGS.SSP |
        SETTINGS.SECURE_CONN | SETTINGS.LE | SETTINGS.BREDR,
      ...(options.info ?? {}),
    },
    indexes: options.indexes ?? [0],
    failures: new Map(),
    silent: new Set(),
  }
  const push_bytes = (bytes) => {
    for (const handler of [...handlers]) handler(bytes)
  }
  const push_event = (event, index, payload = new Uint8Array(0)) => {
    const frame = encode_frame({ opcode: event, index, payload })
    push_bytes(frame)
    return frame
  }
  const complete = (opcode, index, data = new Uint8Array(0), status = 0) => {
    const payload = new Uint8Array(3 + data.length)
    payload[0] = opcode & 0xff
    payload[1] = (opcode >> 8) & 0xff
    payload[2] = status
    payload.set(data, 3)
    return push_event(MGMT_EV.CMD_COMPLETE, index, payload)
  }
  const status_reply = (opcode, index, status = 0) => {
    const payload = Uint8Array.of(opcode & 0xff, (opcode >> 8) & 0xff, status)
    return push_event(MGMT_EV.CMD_STATUS, index, payload)
  }
  const respond = (frame) => {
    if (state.silent.has(frame.opcode)) return
    const failure = state.failures.get(frame.opcode)
    if (failure !== undefined) {
      if (frame.opcode === MGMT_OP.PAIR_DEVICE || frame.opcode === MGMT_OP.CANCEL_PAIR_DEVICE) {
        status_reply(frame.opcode, frame.index, failure)
      } else {
        complete(frame.opcode, frame.index, new Uint8Array(0), failure)
      }
      return
    }
    switch (frame.opcode) {
      case MGMT_OP.READ_VERSION:
        return complete(frame.opcode, frame.index, Uint8Array.of(0x0b, 0x00, 0x00))
      case MGMT_OP.READ_COMMANDS:
        return complete(frame.opcode, frame.index, new Uint8Array(8).fill(0xff))
      case MGMT_OP.READ_INDEX_LIST:
        return complete(frame.opcode, frame.index, index_list_payload(state.indexes))
      case MGMT_OP.READ_INFO:
        return complete(frame.opcode, frame.index, info_payload(state.info))
      case MGMT_OP.PAIR_DEVICE:
      case MGMT_OP.CANCEL_PAIR_DEVICE:
        return status_reply(frame.opcode, frame.index, 0)
      default:
        return complete(frame.opcode, frame.index)
    }
  }
  const transport = {
    async send(bytes) {
      const decoded = decode_frame(bytes)
      frames.push(decoded)
      respond(decoded)
      return undefined
    },
    on_data(handler) {
      handlers.push(handler)
      return () => {
        const at = handlers.indexOf(handler)
        if (at >= 0) handlers.splice(at, 1)
      }
    },
    close() {
      handlers.length = 0
    },
  }
  return { transport, frames, state, push_event, complete, status_reply, push_bytes }
}

export const push_device_found = (mgmt, fields) => {
  const block = fields.eir ?? new Uint8Array(0)
  const payload = new Uint8Array(14 + block.length)
  payload.set(addr_info(fields.address, fields.address_type ?? 0), 0)
  const view = new DataView(payload.buffer)
  view.setInt8(7, fields.rssi ?? -50)
  view.setUint32(8, fields.flags ?? 0, true)
  view.setUint16(12, block.length, true)
  payload.set(block, 14)
  return mgmt.push_event(MGMT_EV.DEVICE_FOUND, fields.index ?? 0, payload)
}

export const push_connected = (mgmt, fields) => {
  const block = fields.eir ?? new Uint8Array(0)
  const payload = new Uint8Array(13 + block.length)
  payload.set(addr_info(fields.address, fields.address_type ?? 0), 0)
  const view = new DataView(payload.buffer)
  view.setUint32(7, fields.flags ?? 0, true)
  view.setUint16(11, block.length, true)
  payload.set(block, 13)
  return mgmt.push_event(MGMT_EV.DEVICE_CONNECTED, fields.index ?? 0, payload)
}

export const push_device_event = (mgmt, event, fields, extra = []) =>
  mgmt.push_event(
    event,
    fields.index ?? 0,
    Uint8Array.from([...addr_info(fields.address, fields.address_type ?? 0), ...extra]),
  )

export const push_new_settings = (mgmt, index, bits) => mgmt.push_event(MGMT_EV.NEW_SETTINGS, index, u32le(bits))

export const setup = async (options = {}) => {
  const bus = options.bus ?? create_bus(options)
  const mgmt = options.mgmt ?? create_mgmt(options)
  let clock = options.clock ?? 1000
  const now = () => clock
  const rfkill = options.rfkill ?? create_rfkill({ read: () => [], now })
  const service = create_service({
    bus,
    transport: mgmt.transport,
    store: options.store ?? null,
    now,
    rfkill,
    connect_device: options.connect_device ?? null,
  })
  const started = await service.start()
  assert.equal(started, true)
  return {
    bus,
    mgmt,
    service,
    rfkill,
    advance: async (ms = 1) => {
      clock += ms
      return service.tick()
    },
  }
}

export const managed = async (bus) => {
  const reply = await bus.invoke({ path: '/', interface: OBJECT_MANAGER, member: 'GetManagedObjects' })
  assert.equal(reply.reply.type, 'method_return')
  return reply.reply.body[0]
}

export const get_property = async (bus, path, iface, name) => {
  const reply = await bus.invoke({
    path,
    interface: PROPERTIES,
    member: 'Get',
    signature: 'ss',
    body: [iface, name],
  })
  return reply.reply
}

export const set_property = (bus, path, iface, name, signature, value) =>
  bus.invoke({
    path,
    interface: PROPERTIES,
    member: 'Set',
    signature: 'ssv',
    body: [iface, name, v(signature, value)],
  })

export const flatten = (sent, member) => sent.filter((entry) => entry.member === member)

export const dec_text = (bytes) => new TextDecoder().decode(bytes).replace(/\0+$/, '')

export const push_event_discovering = (mgmt, index, type, discovering) =>
  mgmt.push_event(MGMT_EV.DISCOVERING, index, Uint8Array.of(type, discovering ? 1 : 0))
