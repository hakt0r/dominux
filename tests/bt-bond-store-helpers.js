import { assert, test } from 'test:runner'
import { remove } from 'rt:io'
import { create_service } from '../src/bt/service.js'
import { create_rfkill } from '../src/bt/rfkill.js'
import { create_store, default_settings, keys_path } from '../src/bt/store.js'
import { decode_frame, encode_frame } from '../src/bt/mgmt/codec.js'
import { MGMT_EV, parse_bdaddr, SETTINGS } from '../src/bt/mgmt/events.js'
import { MGMT_OP } from '../src/bt/mgmt/ops.js'
import { ADAPTER_IFACE, BLUEZ_NAME, DEVICE_IFACE, OBJECT_MANAGER, PROPERTIES } from '../src/bt/dbus/names.js'

export const ADAPTER = 'BC:76:70:1A:2B:3C'
export const HEADSET = '11:22:33:44:55:66'
export const PHONE = '33:44:55:66:77:88'
export const HEADSET_PATH = '/org/bluez/hci0/dev_11_22_33_44_55_66'
export const PHONE_PATH = '/org/bluez/hci0/dev_33_44_55_66_77_88'
export const A2DP = '0000110b-0000-1000-8000-00805f9b34fb'
export const KEY_A = '000102030405060708090a0b0c0d0e0f'
export const KEY_B = '101112131415161718191a1b1c1d1e1f'
export const KEY_C = '202122232425262728292a2b2c2d2e2f'
export const KEY_D = '303132333435363738393a3b3c3d3e3f'
export const KEY_E = 'a0a1a2a3a4a5a6a7a8a9aaabacadaeaf'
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
export const addr_info = (address, type = 0) => Uint8Array.from([...parse_bdaddr(address), type])
export const hex_bytes = (hex) => Uint8Array.from(hex.match(/../g).map((part) => Number.parseInt(part, 16)))
export const dec_text = (bytes) => new TextDecoder().decode(bytes).replace(/\0+$/, '')

export let counter = 0
export const temp_dir = () => `/tmp/dominux-bt-bond-${Date.now()}-${counter++}`
export const ignore = () => {}
export const cleanup = (path) => remove(path, { recursive: true }).catch(ignore)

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
      const reply = [...sent].reverse().find((entry) => entry.replySerial === my_serial) ?? null
      return { message, reply }
    },
  }
}

export const info_payload = () => {
  const out = new Uint8Array(280)
  out.set(parse_bdaddr(ADAPTER), 0)
  const view = new DataView(out.buffer)
  out[6] = 0x0b
  view.setUint16(7, 0x000f, true)
  view.setUint32(9, 0x000fffff, true)
  view.setUint32(13, SETTINGS.POWERED | SETTINGS.CONNECTABLE | SETTINGS.BONDABLE, true)
  out[17] = 0x0c
  out[18] = 0x01
  out[19] = 0x00
  out.set(enc.encode('dominux'), 20)
  return out
}

export const create_mgmt = () => {
  const frames = []
  const handlers = []
  const push_bytes = (bytes) => {
    for (const handler of [...handlers]) handler(bytes)
  }
  const push_event = (event, index, payload = new Uint8Array(0)) => {
    const frame = encode_frame({ opcode: event, index, payload })
    push_bytes(frame)
    return frame
  }
  const complete = (opcode, index, data = new Uint8Array(0)) => {
    const payload = new Uint8Array(3 + data.length)
    payload[0] = opcode & 0xff
    payload[1] = (opcode >> 8) & 0xff
    payload[2] = 0
    payload.set(data, 3)
    return push_event(MGMT_EV.CMD_COMPLETE, index, payload)
  }
  const respond = (frame) => {
    if (frame.opcode === MGMT_OP.READ_VERSION) return complete(frame.opcode, frame.index, Uint8Array.of(0x0b, 0, 0))
    if (frame.opcode === MGMT_OP.READ_COMMANDS) return complete(frame.opcode, frame.index, new Uint8Array(8).fill(0xff))
    if (frame.opcode === MGMT_OP.READ_INDEX_LIST) {
      return complete(frame.opcode, frame.index, concat([u16le(1), u16le(0)]))
    }
    if (frame.opcode === MGMT_OP.READ_INFO) return complete(frame.opcode, frame.index, info_payload())
    if (frame.opcode === MGMT_OP.PAIR_DEVICE || frame.opcode === MGMT_OP.CANCEL_PAIR_DEVICE) {
      return push_event(
        MGMT_EV.CMD_STATUS,
        frame.index,
        Uint8Array.of(frame.opcode & 0xff, (frame.opcode >> 8) & 0xff, 0),
      )
    }
    return complete(frame.opcode, frame.index)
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
      return () => {}
    },
  }
  return { transport, frames, push_event }
}

export const setup = async (store) => {
  const bus = create_bus()
  const mgmt = create_mgmt()
  let clock = 1000
  const now = () => clock
  const rfkill = create_rfkill({ read: () => [], now })
  const service = create_service({ bus, transport: mgmt.transport, store, now, rfkill })
  assert.equal(await service.start(), true)
  await service.tick()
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

export const push_link_key = (mgmt, address, keyHex, storeHint = true) =>
  mgmt.push_event(
    MGMT_EV.NEW_LINK_KEY,
    0,
    Uint8Array.from([
      storeHint ? 1 : 0,
      ...addr_info(address, 0),
      5,
      ...hex_bytes(keyHex),
      4,
    ]),
  )

export const push_ltk = (mgmt, address, keyHex, storeHint = true) =>
  mgmt.push_event(
    MGMT_EV.NEW_LONG_TERM_KEY,
    0,
    Uint8Array.from([
      storeHint ? 1 : 0,
      ...addr_info(address, 1),
      1,
      1,
      16,
      0x34,
      0x12,
      0x88,
      0x77,
      0x66,
      0x55,
      0x44,
      0x33,
      0x22,
      0x11,
      ...hex_bytes(keyHex),
    ]),
  )

export const push_irk = (mgmt, address, keyHex, storeHint = true) =>
  mgmt.push_event(
    MGMT_EV.NEW_IRK,
    0,
    Uint8Array.from([
      storeHint ? 1 : 0,
      ...parse_bdaddr(HEADSET),
      ...addr_info(address, 1),
      ...hex_bytes(keyHex),
    ]),
  )

export const push_csrk = (mgmt, address, keyHex, storeHint = true) =>
  mgmt.push_event(
    MGMT_EV.NEW_CSRK,
    0,
    Uint8Array.from([
      storeHint ? 1 : 0,
      ...addr_info(address, 0),
      2,
      ...hex_bytes(keyHex),
    ]),
  )

export const managed = async (bus) => {
  const reply = await bus.invoke({ path: '/', interface: OBJECT_MANAGER, member: 'GetManagedObjects' })
  return reply.reply.body[0]
}
