import { assert, test } from 'test:runner'
import { create_service } from '../src/bt/service.js'
import { create_rfkill } from '../src/bt/rfkill.js'
import { decode_frame, encode_frame } from '../src/bt/mgmt/codec.js'
import { MGMT_EV, parse_bdaddr, SETTINGS, STATUS } from '../src/bt/mgmt/events.js'
import { MGMT_OP } from '../src/bt/mgmt/ops.js'
import {
  ADAPTER_IFACE,
  AGENT_IFACE,
  AGENT_MANAGER_IFACE,
  BLUEZ_NAME,
  DEVICE_IFACE,
  ERROR,
  OBJECT_MANAGER,
  PROPERTIES,
} from '../src/bt/dbus/names.js'
import { bluez_error } from '../src/bt/dbus/names.js'

export const ADAPTER = 'BC:76:70:1A:2B:3C'
export const HEADSET = '11:22:33:44:55:66'
export const KEYBOARD = 'AA:BB:CC:DD:EE:FF'
export const PHONE = '33:44:55:66:77:88'
export const HEADSET_PATH = '/org/bluez/hci0/dev_11_22_33_44_55_66'
export const KEYBOARD_PATH = '/org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF'
export const PHONE_PATH = '/org/bluez/hci0/dev_33_44_55_66_77_88'
export const ADAPTER_PATH = '/org/bluez/hci0'
export const AGENT_PATH = '/org/dominux/bt/agent'
export const AGENT_PATH_B = '/org/example/agent'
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
export const dec_text = (bytes) => new TextDecoder().decode(bytes).replace(/\0+$/, '')

export const matches = (rule, message) => {
  if (rule.type !== undefined && rule.type !== message.type) return false
  if (rule.path !== undefined && rule.path !== message.path) return false
  if (rule.interface !== undefined && rule.interface !== message.interface) return false
  if (rule.member !== undefined && rule.member !== message.member) return false
  return true
}

export const create_bus = () => {
  const sent = []
  const calls = []
  const names = []
  const handlers = []
  let serial = 100
  let agent_call = async () => []
  const deliver = async (message) => {
    for (const entry of [...handlers]) {
      if (!matches(entry.rule, message)) continue
      await entry.handler(message)
    }
  }
  const bus = {
    unique_name: ':1.10',
    sent,
    calls,
    names,
    set_agent_call(fn) {
      agent_call = fn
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
      const result = await agent_call(request)
      return result instanceof Error ? result : result ?? []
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
  return bus
}

export const info_payload = (info) => {
  const out = new Uint8Array(280)
  out.set(parse_bdaddr(info.address), 0)
  const view = new DataView(out.buffer)
  out[6] = info.version ?? 0x0b
  view.setUint16(7, info.manufacturer ?? 0x000f, true)
  view.setUint32(9, 0x000fffff, true)
  view.setUint32(13, info.current_settings ?? 0, true)
  const cod = info.device_class ?? 0x00010c
  out[17] = cod & 0xff
  out[18] = (cod >> 8) & 0xff
  out[19] = (cod >> 16) & 0xff
  out.set(enc.encode(info.name ?? 'dominux').slice(0, 248), 20)
  return out
}

export const index_list_payload = (indexes) => concat([u16le(indexes.length), ...indexes.map(u16le)])

export const create_mgmt = () => {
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
    },
    failures: new Map(),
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
    const failure = state.failures.get(frame.opcode)
    if (failure !== undefined) {
      return complete(frame.opcode, frame.index, new Uint8Array(0), failure)
    }
    switch (frame.opcode) {
      case MGMT_OP.READ_VERSION:
        return complete(frame.opcode, frame.index, Uint8Array.of(0x0b, 0x00, 0x00))
      case MGMT_OP.READ_COMMANDS:
        return complete(frame.opcode, frame.index, new Uint8Array(8).fill(0xff))
      case MGMT_OP.READ_INDEX_LIST:
        return complete(frame.opcode, frame.index, index_list_payload([0]))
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
  }
  return { transport, frames, state, push_event, complete, status_reply }
}

export const push_device_found = (mgmt, address, eir = new Uint8Array(0)) => {
  const payload = new Uint8Array(14 + eir.length)
  payload.set(addr_info(address, 0), 0)
  const view = new DataView(payload.buffer)
  view.setInt8(7, -45)
  view.setUint16(12, eir.length, true)
  payload.set(eir, 14)
  return mgmt.push_event(MGMT_EV.DEVICE_FOUND, 0, payload)
}

export const push_confirm = (mgmt, address, value, hint = 1) => {
  const payload = new Uint8Array(12)
  payload.set(addr_info(address, 0), 0)
  payload[7] = hint
  new DataView(payload.buffer).setUint32(8, value, true)
  return mgmt.push_event(MGMT_EV.USER_CONFIRM_REQUEST, 0, payload)
}

export const push_passkey_request = (mgmt, address) =>
  mgmt.push_event(MGMT_EV.USER_PASSKEY_REQUEST, 0, addr_info(address, 0))

export const push_pin_request = (mgmt, address, secure = true) =>
  mgmt.push_event(MGMT_EV.PIN_CODE_REQUEST, 0, Uint8Array.from([...addr_info(address, 0), secure ? 1 : 0]))

export const push_passkey_notify = (mgmt, address, passkey, entered = 2) => {
  const payload = new Uint8Array(12)
  payload.set(addr_info(address, 0), 0)
  new DataView(payload.buffer).setUint32(7, passkey, true)
  payload[11] = entered
  return mgmt.push_event(MGMT_EV.PASSKEY_NOTIFY, 0, payload)
}

export const push_auth_failed = (mgmt, address, status = STATUS.AUTH_FAILED) =>
  mgmt.push_event(MGMT_EV.AUTH_FAILED, 0, Uint8Array.from([...addr_info(address, 0), status]))

export const push_new_link_key = (mgmt, address, key, store_hint = true) =>
  mgmt.push_event(
    MGMT_EV.NEW_LINK_KEY,
    0,
    Uint8Array.from([
      store_hint ? 1 : 0,
      ...addr_info(address, 0),
      5,
      ...key,
      0,
    ]),
  )

export const setup = async () => {
  const bus = create_bus()
  const mgmt = create_mgmt()
  let clock = 1000
  const now = () => clock
  const rfkill = create_rfkill({ read: () => [], now })
  const service = create_service({ bus, transport: mgmt.transport, store: null, now, rfkill })
  assert.equal(await service.start(), true)
  await service.tick()
  bus.sent.length = 0
  bus.calls.length = 0
  mgmt.frames.length = 0
  return {
    bus,
    mgmt,
    service,
    advance: async (ms = 1) => {
      clock += ms
      return service.tick()
    },
  }
}

export const add_device = async (ctx, address, path) => {
  push_device_found(ctx.mgmt, address)
  await ctx.advance(1)
  ctx.bus.sent.length = 0
  ctx.mgmt.frames.length = 0
  return path
}

export const register_agent = async (bus, sender, path = AGENT_PATH, capability = 'KeyboardDisplay') => {
  const result = await bus.invoke({
    sender,
    path: '/org/bluez',
    interface: AGENT_MANAGER_IFACE,
    member: 'RegisterAgent',
    signature: 'os',
    body: [path, capability],
  })
  assert.equal(result.reply.type, 'method_return', result.reply?.body?.[0])
  return result
}

export const begin_pair = (bus, sender, path) => bus.invoke({ sender, path, interface: DEVICE_IFACE, member: 'Pair' })

export const start_pair = async (ctx, sender, path) => {
  const pending = begin_pair(ctx.bus, sender, path)
  await settle()
  return pending
}

export const agent_call_of = (bus, member) => bus.calls.filter((request) => request.member === member).at(-1)
