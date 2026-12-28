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
import {
  ADAPTER,
  ADAPTER_PATH,
  add_device,
  addr_info,
  agent_call_of,
  AGENT_PATH,
  AGENT_PATH_B,
  begin_pair,
  concat,
  create_bus,
  create_mgmt,
  dec_text,
  enc,
  HEADSET,
  HEADSET_PATH,
  index_list_payload,
  info_payload,
  key_bytes,
  KEYBOARD,
  KEYBOARD_PATH,
  matches,
  PHONE,
  PHONE_PATH,
  push_auth_failed,
  push_confirm,
  push_device_found,
  push_new_link_key,
  push_passkey_notify,
  push_passkey_request,
  push_pin_request,
  register_agent,
  settle,
  setup,
  start_pair,
  u16le,
  u32le,
  v,
} from './bt-pairing-helpers.js'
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
    path: HEADSET_PATH,
    interface: PROPERTIES,
    member: 'Get',
    signature: 'ss',
    body: [DEVICE_IFACE, 'Paired'],
  })
  assert.deepEqual(paired.reply.body[0], v('b', true))
  const bonded = await ctx.bus.invoke({
    path: HEADSET_PATH,
    interface: PROPERTIES,
    member: 'Get',
    signature: 'ss',
    body: [DEVICE_IFACE, 'Bonded'],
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
    sender: ':1.9',
    path: '/org/bluez',
    interface: AGENT_MANAGER_IFACE,
    member: 'UnregisterAgent',
    signature: 'o',
    body: [AGENT_PATH],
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
    path: HEADSET_PATH,
    interface: DEVICE_IFACE,
    member: 'CancelPairing',
  })
  assert.equal(cancel.reply.type, 'method_return')
  await settle()
  assert.ok(ctx.mgmt.frames.some((frame) => frame.opcode === MGMT_OP.CANCEL_PAIR_DEVICE))
  assert.ok(ctx.bus.calls.some((request) => request.member === 'Cancel'))
  const result = await pairing
  assert.equal(result.reply.type, 'error')
  assert.equal(result.reply.errorName, ERROR.Canceled)
  const missing = await ctx.bus.invoke({
    path: HEADSET_PATH,
    interface: DEVICE_IFACE,
    member: 'CancelPairing',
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
    path: '/org/freedesktop/DBus',
    interface: 'org.freedesktop.DBus',
    member: 'NameOwnerChanged',
    signature: 'sss',
    body: [':1.9', ':', ''],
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
    sender: ':1.9',
    path: '/org/bluez',
    interface: AGENT_MANAGER_IFACE,
    member: 'RegisterAgent',
    signature: 'os',
    body: [AGENT_PATH_B, 'DisplayOnly'],
  })
  assert.equal(duplicate.reply.errorName, ERROR.AlreadyExists)
  const bad_capability = await ctx.bus.invoke({
    sender: ':1.11',
    path: '/org/bluez',
    interface: AGENT_MANAGER_IFACE,
    member: 'RegisterAgent',
    signature: 'os',
    body: [AGENT_PATH, 'Telepathy'],
  })
  assert.equal(bad_capability.reply.errorName, ERROR.InvalidArguments)
  const invalid_path = await ctx.bus.invoke({
    sender: ':1.11',
    path: '/org/bluez',
    interface: AGENT_MANAGER_IFACE,
    member: 'RegisterAgent',
    signature: 'os',
    body: ['not/a/path', 'KeyboardDisplay'],
  })
  assert.equal(invalid_path.reply.errorName, ERROR.InvalidArguments)

  const default_agent = await ctx.bus.invoke({
    sender: ':1.10',
    path: '/org/bluez',
    interface: AGENT_MANAGER_IFACE,
    member: 'RequestDefaultAgent',
    signature: 'o',
    body: [AGENT_PATH_B],
  })
  assert.equal(default_agent.reply.type, 'method_return')
  const wrong_default = await ctx.bus.invoke({
    sender: ':1.9',
    path: '/org/bluez',
    interface: AGENT_MANAGER_IFACE,
    member: 'RequestDefaultAgent',
    signature: 'o',
    body: [AGENT_PATH_B],
  })
  assert.equal(wrong_default.reply.errorName, ERROR.DoesNotExist)
  const unknown_unregister = await ctx.bus.invoke({
    sender: ':1.10',
    path: '/org/bluez',
    interface: AGENT_MANAGER_IFACE,
    member: 'UnregisterAgent',
    signature: 'o',
    body: [AGENT_PATH],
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
    sender: ':1.10',
    path: '/org/bluez',
    interface: AGENT_MANAGER_IFACE,
    member: 'UnregisterAgent',
    signature: 'o',
    body: [AGENT_PATH_B],
  })
  const non_agent = await start_pair(ctx, ':1.12', PHONE_PATH)
  assert.equal(non_agent.reply.type, 'error')
  assert.equal(non_agent.reply.errorName, ERROR.NotAuthorized)
  ctx.service.stop()
})
