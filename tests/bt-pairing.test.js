import { test, assert } from 'test:runner'
import { create_service } from '../src/bt/service.js'
import { create_rfkill } from '../src/bt/rfkill.js'
import { decode_frame, encode_frame } from '../src/bt/mgmt/codec.js'
import { MGMT_EV, SETTINGS, STATUS, parse_bdaddr } from '../src/bt/mgmt/events.js'
import { MGMT_OP } from '../src/bt/mgmt/ops.js'
import {
  AGENT_IFACE, AGENT_MANAGER_IFACE, ADAPTER_IFACE, BLUEZ_NAME, DEVICE_IFACE, ERROR,
  OBJECT_MANAGER, PROPERTIES,
} from '../src/bt/dbus/names.js'
import { bluez_error } from '../src/bt/dbus/names.js'

const ADAPTER = 'BC:76:70:1A:2B:3C'
const HEADSET = '11:22:33:44:55:66'
const KEYBOARD = 'AA:BB:CC:DD:EE:FF'
const PHONE = '33:44:55:66:77:88'
const HEADSET_PATH = '/org/bluez/hci0/dev_11_22_33_44_55_66'
const KEYBOARD_PATH = '/org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF'
const PHONE_PATH = '/org/bluez/hci0/dev_33_44_55_66_77_88'
const ADAPTER_PATH = '/org/bluez/hci0'
const AGENT_PATH = '/org/dominux/bt/agent'
const AGENT_PATH_B = '/org/example/agent'
const v = (signature, value) => ({ signature, value })
const settle = () => new Promise((resolve) => {
  setTimeout(resolve, 0)
})
const enc = new TextEncoder()
const concat = (parts) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}
const u16le = (value) => Uint8Array.of(value & 0xff, (value >> 8) & 0xff)
const u32le = (value) => Uint8Array.of(value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, (value >> 24) & 0xff)
const addr_info = (address, type = 0) => Uint8Array.from([...parse_bdaddr(address), type])
const key_bytes = (base = 0) => Uint8Array.from({ length: 16 }, (_, index) => (base + index) & 0xff)
const dec_text = (bytes) => new TextDecoder().decode(bytes).replace(/\0+$/, '')

const matches = (rule, message) => {
  if (rule.type !== undefined && rule.type !== message.type) return false
  if (rule.path !== undefined && rule.path !== message.path) return false
  if (rule.interface !== undefined && rule.interface !== message.interface) return false
  if (rule.member !== undefined && rule.member !== message.member) return false
  return true
}

const create_bus = () => {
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

const info_payload = (info) => {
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

const index_list_payload = (indexes) => concat([u16le(indexes.length), ...indexes.map(u16le)])

const create_mgmt = () => {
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

const push_device_found = (mgmt, address, eir = new Uint8Array(0)) => {
  const payload = new Uint8Array(14 + eir.length)
  payload.set(addr_info(address, 0), 0)
  const view = new DataView(payload.buffer)
  view.setInt8(7, -45)
  view.setUint16(12, eir.length, true)
  payload.set(eir, 14)
  return mgmt.push_event(MGMT_EV.DEVICE_FOUND, 0, payload)
}

const push_confirm = (mgmt, address, value, hint = 1) => {
  const payload = new Uint8Array(12)
  payload.set(addr_info(address, 0), 0)
  payload[7] = hint
  new DataView(payload.buffer).setUint32(8, value, true)
  return mgmt.push_event(MGMT_EV.USER_CONFIRM_REQUEST, 0, payload)
}

const push_passkey_request = (mgmt, address) =>
  mgmt.push_event(MGMT_EV.USER_PASSKEY_REQUEST, 0, addr_info(address, 0))

const push_pin_request = (mgmt, address, secure = true) =>
  mgmt.push_event(MGMT_EV.PIN_CODE_REQUEST, 0, Uint8Array.from([...addr_info(address, 0), secure ? 1 : 0]))

const push_passkey_notify = (mgmt, address, passkey, entered = 2) => {
  const payload = new Uint8Array(12)
  payload.set(addr_info(address, 0), 0)
  new DataView(payload.buffer).setUint32(7, passkey, true)
  payload[11] = entered
  return mgmt.push_event(MGMT_EV.PASSKEY_NOTIFY, 0, payload)
}

const push_auth_failed = (mgmt, address, status = STATUS.AUTH_FAILED) =>
  mgmt.push_event(MGMT_EV.AUTH_FAILED, 0, Uint8Array.from([...addr_info(address, 0), status]))

const push_new_link_key = (mgmt, address, key, store_hint = true) =>
  mgmt.push_event(MGMT_EV.NEW_LINK_KEY, 0, Uint8Array.from([
    store_hint ? 1 : 0, ...addr_info(address, 0), 5, ...key, 0,
  ]))

const setup = async () => {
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

const add_device = async (ctx, address, path) => {
  push_device_found(ctx.mgmt, address)
  await ctx.advance(1)
  ctx.bus.sent.length = 0
  ctx.mgmt.frames.length = 0
  return path
}

const register_agent = async (bus, sender, path = AGENT_PATH, capability = 'KeyboardDisplay') => {
  const result = await bus.invoke({
    sender, path: '/org/bluez', interface: AGENT_MANAGER_IFACE, member: 'RegisterAgent',
    signature: 'os', body: [path, capability],
  })
  assert.equal(result.reply.type, 'method_return', result.reply?.body?.[0])
  return result
}

const begin_pair = (bus, sender, path) =>
  bus.invoke({ sender, path, interface: DEVICE_IFACE, member: 'Pair' })

const start_pair = async (ctx, sender, path) => {
  const pending = begin_pair(ctx.bus, sender, path)
  await settle()
  return pending
}

const agent_call_of = (bus, member) => bus.calls.filter((request) => request.member === member).at(-1)

await test('Pair selects caller agent, confirms passkey and completes on NEW_LINK_KEY', async () => {
  const ctx = await setup()
  await add_device(ctx, HEADSET, HEADSET_PATH)
  await register_agent(ctx.bus, ':1.9')

  let resolve_confirm = null
  ctx.bus.set_agent_call((request) => {
    if (request.member === 'RequestConfirmation') {
      return new Promise((resolve) => {
        resolve_confirm = resolve
      })
    }
    return []
  })
  const pairing = start_pair(ctx, ':1.9', HEADSET_PATH)
  await settle()
  const pair_frame = ctx.mgmt.frames.find((frame) => frame.opcode === MGMT_OP.PAIR_DEVICE)
  assert.ok(pair_frame !== undefined)
  assert.equal(pair_frame.payload[7], 4)

  push_confirm(ctx.mgmt, HEADSET, 123456)
  await settle()
  const confirm_call = agent_call_of(ctx.bus, 'RequestConfirmation')
  assert.equal(confirm_call.destination, ':1.9')
  assert.equal(confirm_call.path, AGENT_PATH)
  assert.equal(confirm_call.interface, AGENT_IFACE)
  assert.equal(confirm_call.signature, 'ou')
  assert.deepEqual(confirm_call.body, [HEADSET_PATH, 123456])
  assert.equal(resolve_confirm !== null, true)
  resolve_confirm([])
  await settle()
  const confirm_reply = ctx.mgmt.frames.find((frame) => frame.opcode === MGMT_OP.USER_CONFIRM_REPLY)
  assert.ok(confirm_reply !== undefined)
  assert.deepEqual([...confirm_reply.payload.slice(0, 7)], [...addr_info(HEADSET, 0)])

  push_new_link_key(ctx.mgmt, HEADSET, key_bytes(0))
  await settle()
  const result = await pairing
  assert.equal(result.reply.type, 'method_return')
  assert.equal(result.reply.signature, '')
  const paired = await ctx.bus.invoke({
    path: HEADSET_PATH, interface: PROPERTIES, member: 'Get', signature: 'ss', body: [DEVICE_IFACE, 'Paired'],
  })
  assert.deepEqual(paired.reply.body[0], v('b', true))
  const bonded = await ctx.bus.invoke({
    path: HEADSET_PATH, interface: PROPERTIES, member: 'Get', signature: 'ss', body: [DEVICE_IFACE, 'Bonded'],
  })
  assert.deepEqual(bonded.reply.body[0], v('b', true))
  ctx.service.stop()
})

await test('RequestPasskey replies with u32 and agent rejection maps to BlueZ error names', async () => {
  const ctx = await setup()
  await add_device(ctx, HEADSET, HEADSET_PATH)
  await add_device(ctx, KEYBOARD, KEYBOARD_PATH)
  await register_agent(ctx.bus, ':1.9')
  ctx.bus.set_agent_call((request) => {
    if (request.member === 'RequestPasskey') return [654321]
    if (request.member === 'RequestConfirmation') return bluez_error('Rejected', 'no')
    return []
  })
  const first = start_pair(ctx, ':1.9', HEADSET_PATH)
  await settle()
  push_passkey_request(ctx.mgmt, HEADSET)
  await settle()
  const passkey_call = agent_call_of(ctx.bus, 'RequestPasskey')
  assert.equal(passkey_call.signature, 'o')
  assert.deepEqual(passkey_call.body, [HEADSET_PATH])
  const passkey_reply = ctx.mgmt.frames.find((frame) => frame.opcode === MGMT_OP.USER_PASSKEY_REPLY)
  assert.ok(passkey_reply !== undefined)
  assert.equal(new DataView(passkey_reply.payload.buffer).getUint32(7, true), 654321)
  push_auth_failed(ctx.mgmt, HEADSET, STATUS.REJECTED)
  await settle()
  const first_result = await first
  assert.equal(first_result.reply.type, 'error')
  assert.equal(first_result.reply.errorName, ERROR.Rejected)

  const second = start_pair(ctx, ':1.9', KEYBOARD_PATH)
  await settle()
  push_confirm(ctx.mgmt, KEYBOARD, 111111)
  await settle()
  const neg_reply = ctx.mgmt.frames.find((frame) => frame.opcode === MGMT_OP.USER_CONFIRM_NEG_REPLY)
  assert.ok(neg_reply !== undefined)
  const second_result = await second
  assert.equal(second_result.reply.errorName, ERROR.Rejected)
  ctx.service.stop()
})

await test('legacy PIN uses DisplayPinCode for display agents and RequestPinCode for keyboards', async () => {
  const ctx = await setup()
  await add_device(ctx, HEADSET, HEADSET_PATH)
  await add_device(ctx, KEYBOARD, KEYBOARD_PATH)
  await register_agent(ctx.bus, ':1.9', AGENT_PATH, 'DisplayOnly')
  ctx.bus.set_agent_call(() => [])
  const display_pair = start_pair(ctx, ':1.9', HEADSET_PATH)
  await settle()
  push_pin_request(ctx.mgmt, HEADSET)
  await settle()
  const display_call = agent_call_of(ctx.bus, 'DisplayPinCode')
  assert.ok(display_call !== undefined)
  assert.equal(display_call.signature, 'os')
  const pin = String(display_call.body[1])
  assert.equal(pin.length, 6)
  const pin_reply = ctx.mgmt.frames.find((frame) => frame.opcode === MGMT_OP.PIN_CODE_REPLY)
  assert.ok(pin_reply !== undefined)
  assert.equal(pin_reply.payload[7], pin.length)
  assert.equal(dec_text(pin_reply.payload.slice(8, 24)), pin)

  await ctx.bus.invoke({
    sender: ':1.9', path: '/org/bluez', interface: AGENT_MANAGER_IFACE, member: 'UnregisterAgent',
    signature: 'o', body: [AGENT_PATH],
  })
  await register_agent(ctx.bus, ':1.9', AGENT_PATH, 'KeyboardDisplay')
  ctx.bus.set_agent_call((request) => (request.member === 'RequestPinCode' ? ['4321'] : []))
  push_auth_failed(ctx.mgmt, HEADSET, STATUS.CANCELED)
  await display_pair
  const request_pair = start_pair(ctx, ':1.9', KEYBOARD_PATH)
  await settle()
  push_pin_request(ctx.mgmt, KEYBOARD)
  await settle()
  const pin_call = agent_call_of(ctx.bus, 'RequestPinCode')
  assert.equal(pin_call.signature, 'o')
  const second_reply = ctx.mgmt.frames.filter((frame) => frame.opcode === MGMT_OP.PIN_CODE_REPLY).at(-1)
  assert.equal(dec_text(second_reply.payload.slice(8, 24)), '4321')
  push_new_link_key(ctx.mgmt, KEYBOARD, key_bytes(16))
  await settle()
  assert.equal((await request_pair).reply.type, 'method_return')
  ctx.service.stop()
})

await test('PASSKEY_NOTIFY displays the passkey without blocking pairing', async () => {
  const ctx = await setup()
  await add_device(ctx, HEADSET, HEADSET_PATH)
  await register_agent(ctx.bus, ':1.9')
  ctx.bus.set_agent_call(() => [])
  const pairing = start_pair(ctx, ':1.9', HEADSET_PATH)
  await settle()
  push_passkey_notify(ctx.mgmt, HEADSET, 112233, 4)
  await settle()
  const display = agent_call_of(ctx.bus, 'DisplayPasskey')
  assert.equal(display.signature, 'ouq')
  assert.deepEqual(display.body, [HEADSET_PATH, 112233, 4])
  push_new_link_key(ctx.mgmt, HEADSET, key_bytes(32))
  await settle()
  assert.equal((await pairing).reply.type, 'method_return')
  ctx.service.stop()
})

await test('CancelPairing and timeouts send CANCEL_PAIR_DEVICE, cancel the agent and return Canceled', async () => {
  const ctx = await setup()
  await add_device(ctx, HEADSET, HEADSET_PATH)
  await register_agent(ctx.bus, ':1.9')
  let solver = null
  ctx.bus.set_agent_call((request) => {
    if (request.member === 'RequestConfirmation') {
      return new Promise((resolve) => {
        solver = resolve
      })
    }
    return []
  })
  const pairing = start_pair(ctx, ':1.9', HEADSET_PATH)
  await settle()
  push_confirm(ctx.mgmt, HEADSET, 222222)
  await settle()
  assert.ok(solver !== null)
  const cancel = await ctx.bus.invoke({
    path: HEADSET_PATH, interface: DEVICE_IFACE, member: 'CancelPairing',
  })
  assert.equal(cancel.reply.type, 'method_return')
  await settle()
  assert.ok(ctx.mgmt.frames.some((frame) => frame.opcode === MGMT_OP.CANCEL_PAIR_DEVICE))
  assert.ok(ctx.bus.calls.some((request) => request.member === 'Cancel'))
  const result = await pairing
  assert.equal(result.reply.type, 'error')
  assert.equal(result.reply.errorName, ERROR.Canceled)
  const missing = await ctx.bus.invoke({
    path: HEADSET_PATH, interface: DEVICE_IFACE, member: 'CancelPairing',
  })
  assert.equal(missing.reply.errorName, ERROR.Failed)

  const second = start_pair(ctx, ':1.9', HEADSET_PATH)
  await settle()
  push_confirm(ctx.mgmt, HEADSET, 333333)
  await settle()
  await ctx.advance(30001)
  const timed_out = await second
  assert.equal(timed_out.reply.errorName, ERROR.Canceled)
  ctx.service.stop()
})

await test('client disconnect drops pending prompts, removes agents and cleans discovery', async () => {
  const ctx = await setup()
  await add_device(ctx, HEADSET, HEADSET_PATH)
  await register_agent(ctx.bus, ':1.9')
  ctx.bus.set_agent_call(() => new Promise(() => {}))
  const pairing = start_pair(ctx, ':1.9', HEADSET_PATH)
  await settle()
  push_confirm(ctx.mgmt, HEADSET, 444444)
  await settle()
  const before_cancel = ctx.mgmt.frames.filter((frame) => frame.opcode === MGMT_OP.CANCEL_PAIR_DEVICE).length
  await ctx.bus.signal({
    path: '/org/freedesktop/DBus', interface: 'org.freedesktop.DBus', member: 'NameOwnerChanged',
    signature: 'sss', body: [':1.9', ':', ''],
  })
  await settle()
  const result = await pairing
  assert.equal(result.reply.errorName, ERROR.Canceled)
  assert.equal(ctx.mgmt.frames.filter((frame) => frame.opcode === MGMT_OP.CANCEL_PAIR_DEVICE).length, before_cancel + 1)
  assert.equal(ctx.service.bridge.get(':1.9'), null)
  ctx.service.stop()
})

await test('AgentManager1 routes per sender, tracks default agent and validates capabilities', async () => {
  const ctx = await setup()
  await add_device(ctx, HEADSET, HEADSET_PATH)
  await add_device(ctx, KEYBOARD, KEYBOARD_PATH)
  await add_device(ctx, PHONE, PHONE_PATH)
  await register_agent(ctx.bus, ':1.9', AGENT_PATH, 'KeyboardDisplay')
  await register_agent(ctx.bus, ':1.10', AGENT_PATH_B, 'DisplayOnly')

  const duplicate = await ctx.bus.invoke({
    sender: ':1.9', path: '/org/bluez', interface: AGENT_MANAGER_IFACE, member: 'RegisterAgent',
    signature: 'os', body: [AGENT_PATH_B, 'DisplayOnly'],
  })
  assert.equal(duplicate.reply.errorName, ERROR.AlreadyExists)
  const bad_capability = await ctx.bus.invoke({
    sender: ':1.11', path: '/org/bluez', interface: AGENT_MANAGER_IFACE, member: 'RegisterAgent',
    signature: 'os', body: [AGENT_PATH, 'Telepathy'],
  })
  assert.equal(bad_capability.reply.errorName, ERROR.InvalidArguments)
  const invalid_path = await ctx.bus.invoke({
    sender: ':1.11', path: '/org/bluez', interface: AGENT_MANAGER_IFACE, member: 'RegisterAgent',
    signature: 'os', body: ['not/a/path', 'KeyboardDisplay'],
  })
  assert.equal(invalid_path.reply.errorName, ERROR.InvalidArguments)

  const default_agent = await ctx.bus.invoke({
    sender: ':1.10', path: '/org/bluez', interface: AGENT_MANAGER_IFACE, member: 'RequestDefaultAgent',
    signature: 'o', body: [AGENT_PATH_B],
  })
  assert.equal(default_agent.reply.type, 'method_return')
  const wrong_default = await ctx.bus.invoke({
    sender: ':1.9', path: '/org/bluez', interface: AGENT_MANAGER_IFACE, member: 'RequestDefaultAgent',
    signature: 'o', body: [AGENT_PATH_B],
  })
  assert.equal(wrong_default.reply.errorName, ERROR.DoesNotExist)
  const unknown_unregister = await ctx.bus.invoke({
    sender: ':1.10', path: '/org/bluez', interface: AGENT_MANAGER_IFACE, member: 'UnregisterAgent',
    signature: 'o', body: [AGENT_PATH],
  })
  assert.equal(unknown_unregister.reply.errorName, ERROR.DoesNotExist)

  ctx.bus.set_agent_call(() => [])
  const pair_a = start_pair(ctx, ':1.9', HEADSET_PATH)
  await settle()
  push_confirm(ctx.mgmt, HEADSET, 555555)
  await settle()
  const call_a = agent_call_of(ctx.bus, 'RequestConfirmation')
  assert.equal(call_a.destination, ':1.9')
  assert.equal(call_a.path, AGENT_PATH)
  push_new_link_key(ctx.mgmt, HEADSET, key_bytes(48))
  await settle()
  await pair_a

  ctx.bus.calls.length = 0
  const pair_c = start_pair(ctx, ':1.11', KEYBOARD_PATH)
  await settle()
  const pair_frame = ctx.mgmt.frames.filter((frame) => frame.opcode === MGMT_OP.PAIR_DEVICE).at(-1)
  assert.equal(pair_frame.payload[7], 0)
  push_confirm(ctx.mgmt, KEYBOARD, 666666)
  await settle()
  const call_c = agent_call_of(ctx.bus, 'RequestConfirmation')
  assert.equal(call_c.destination, ':1.10')
  assert.equal(call_c.path, AGENT_PATH_B)
  push_new_link_key(ctx.mgmt, KEYBOARD, key_bytes(64))
  await settle()
  assert.equal((await pair_c).reply.type, 'method_return')

  await ctx.bus.invoke({
    sender: ':1.10', path: '/org/bluez', interface: AGENT_MANAGER_IFACE, member: 'UnregisterAgent',
    signature: 'o', body: [AGENT_PATH_B],
  })
  const non_agent = await start_pair(ctx, ':1.12', PHONE_PATH)
  assert.equal(non_agent.reply.type, 'error')
  assert.equal(non_agent.reply.errorName, ERROR.NotAuthorized)
  ctx.service.stop()
})

await test('Pair reports NotAuthorized without an agent, AlreadyExists when paired and InProgress while pairing', async () => {
  const ctx = await setup()
  await add_device(ctx, HEADSET, HEADSET_PATH)
  const no_agent = await start_pair(ctx, ':1.9', HEADSET_PATH)
  assert.equal(no_agent.reply.errorName, ERROR.NotAuthorized)

  await register_agent(ctx.bus, ':1.9')
  ctx.bus.set_agent_call(() => [])
  const first = start_pair(ctx, ':1.9', HEADSET_PATH)
  await settle()
  const second = await start_pair(ctx, ':1.9', HEADSET_PATH)
  assert.equal(second.reply.errorName, ERROR.InProgress)
  push_new_link_key(ctx.mgmt, HEADSET, key_bytes(80))
  await settle()
  assert.equal((await first).reply.type, 'method_return')

  const already = await start_pair(ctx, ':1.9', HEADSET_PATH)
  assert.equal(already.reply.errorName, ERROR.AlreadyExists)

  const unknown = await ctx.bus.invoke({
    path: '/org/bluez/hci0/dev_FF_FF_FF_FF_FF_FF', interface: DEVICE_IFACE, member: 'Pair',
  })
  assert.equal(unknown.reply.errorName, ERROR.UnknownObject)
  ctx.service.stop()
})

await test('unregistering an agent while a prompt is pending cancels the pairing', async () => {
  const ctx = await setup()
  await add_device(ctx, HEADSET, HEADSET_PATH)
  await register_agent(ctx.bus, ':1.9')
  ctx.bus.set_agent_call((request) => (request.member === 'RequestConfirmation' ? new Promise(() => {}) : []))
  const pairing = start_pair(ctx, ':1.9', HEADSET_PATH)
  await settle()
  push_confirm(ctx.mgmt, HEADSET, 777777)
  await settle()
  const removed = await ctx.bus.invoke({
    sender: ':1.9', path: '/org/bluez', interface: AGENT_MANAGER_IFACE, member: 'UnregisterAgent',
    signature: 'o', body: [AGENT_PATH],
  })
  assert.equal(removed.reply.type, 'method_return')
  await settle()
  const result = await pairing
  assert.equal(result.reply.errorName, ERROR.Canceled)
  assert.ok(ctx.mgmt.frames.some((frame) => frame.opcode === MGMT_OP.CANCEL_PAIR_DEVICE))
  ctx.service.stop()
})
