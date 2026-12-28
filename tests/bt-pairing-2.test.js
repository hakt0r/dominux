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
    path: '/org/bluez/hci0/dev_FF_FF_FF_FF_FF_FF',
    interface: DEVICE_IFACE,
    member: 'Pair',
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
    sender: ':1.9',
    path: '/org/bluez',
    interface: AGENT_MANAGER_IFACE,
    member: 'UnregisterAgent',
    signature: 'o',
    body: [AGENT_PATH],
  })
  assert.equal(removed.reply.type, 'method_return')
  await settle()
  const result = await pairing
  assert.equal(result.reply.errorName, ERROR.Canceled)
  assert.ok(ctx.mgmt.frames.some((frame) => frame.opcode === MGMT_OP.CANCEL_PAIR_DEVICE))
  ctx.service.stop()
})
