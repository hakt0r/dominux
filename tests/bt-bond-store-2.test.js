import { assert, test } from 'test:runner'
import { remove } from 'rt:io'
import { create_service } from '../src/bt/service.js'
import { create_rfkill } from '../src/bt/rfkill.js'
import { create_store, default_settings, keys_path } from '../src/bt/store.js'
import { decode_frame, encode_frame } from '../src/bt/mgmt/codec.js'
import { MGMT_EV, parse_bdaddr, SETTINGS } from '../src/bt/mgmt/events.js'
import { MGMT_OP } from '../src/bt/mgmt/ops.js'
import { ADAPTER_IFACE, BLUEZ_NAME, DEVICE_IFACE, OBJECT_MANAGER, PROPERTIES } from '../src/bt/dbus/names.js'
import {
  A2DP,
  ADAPTER,
  addr_info,
  cleanup,
  concat,
  counter,
  create_bus,
  create_mgmt,
  dec_text,
  enc,
  HEADSET,
  HEADSET_PATH,
  hex_bytes,
  ignore,
  info_payload,
  KEY_A,
  KEY_B,
  KEY_C,
  KEY_D,
  KEY_E,
  managed,
  matches,
  PHONE,
  PHONE_PATH,
  push_csrk,
  push_irk,
  push_link_key,
  push_ltk,
  settle,
  setup,
  temp_dir,
  u16le,
  v,
} from './bt-bond-store-helpers.js'
await test('bond key events persist only with store_hint and restart loads them before powering on', async () => {
  const dir = temp_dir()
  const store = create_store({ dir })
  assert.equal(await store.save_settings({ ...default_settings(), powered: true }), true)
  const first = await setup(store)
  push_link_key(first.mgmt, HEADSET, KEY_A, true)
  await first.advance(1)
  const after_store = await store.load_keys()
  assert.deepEqual(after_store.link_keys.map((entry) => entry.key), [KEY_A])
  assert.equal(after_store.link_keys[0].address, HEADSET)
  const saved_device = await store.load_device(HEADSET)
  assert.equal(saved_device.paired, true)
  assert.equal(saved_device.bonded, true)

  push_link_key(first.mgmt, HEADSET, KEY_B, false)
  await first.advance(1)
  assert.deepEqual((await store.load_keys()).link_keys.map((entry) => entry.key), [KEY_A])

  push_ltk(first.mgmt, PHONE, KEY_B, true)
  push_irk(first.mgmt, PHONE, KEY_C, true)
  push_csrk(first.mgmt, HEADSET, KEY_D, true)
  await first.advance(1)
  const keys = await store.load_keys()
  assert.equal(keys.long_term_keys[0].address, PHONE)
  assert.equal(keys.long_term_keys[0].key, KEY_B)
  assert.equal(keys.long_term_keys[0].rand, '1122334455667788')
  assert.equal(keys.irks[0].address, PHONE)
  assert.equal(keys.irks[0].key, KEY_C)
  assert.equal(keys.csrks[0].key, KEY_D)
  assert.ok(keys_path(dir).endsWith('keys.json'))
  first.service.stop()

  const second = await setup(store)
  const frames = second.mgmt.frames
  const at = (opcode) => frames.findIndex((frame) => frame.opcode === opcode)
  assert.ok(at(MGMT_OP.LOAD_LINK_KEYS) > 0)
  assert.ok(at(MGMT_OP.LOAD_LONG_TERM_KEYS) > at(MGMT_OP.LOAD_LINK_KEYS))
  assert.ok(at(MGMT_OP.LOAD_IRKS) > at(MGMT_OP.LOAD_LONG_TERM_KEYS))
  assert.ok(at(MGMT_OP.SET_POWERED) > at(MGMT_OP.LOAD_IRKS))
  const link = frames[at(MGMT_OP.LOAD_LINK_KEYS)]
  assert.deepEqual([...link.payload.slice(11, 27)], [...hex_bytes(KEY_A)])
  const ltk = frames[at(MGMT_OP.LOAD_LONG_TERM_KEYS)]
  assert.deepEqual([...ltk.payload.slice(22, 38)], [...hex_bytes(KEY_B)])
  const irk = frames[at(MGMT_OP.LOAD_IRKS)]
  assert.deepEqual([...irk.payload.slice(9, 25)], [...hex_bytes(KEY_C)])
  const objects = await managed(second.bus)
  assert.deepEqual(objects.get(HEADSET_PATH).get(DEVICE_IFACE).get('Paired'), v('b', true))
  second.service.stop()
  await cleanup(dir)
})
await test('RemoveDevice and DEVICE_UNPAIRED clear the bond and device files for that address only', async () => {
  const dir = temp_dir()
  const store = create_store({ dir })
  assert.equal(await store.save_settings({ ...default_settings(), powered: true }), true)
  assert.equal(
    await store.save_keys({
      version: 1,
      link_keys: [
        { address: HEADSET, address_type: 0, type: 5, key: KEY_A, pin_len: 4 },
        { address: PHONE, address_type: 0, type: 5, key: KEY_B, pin_len: 4 },
      ],
      long_term_keys: [{
        address: PHONE,
        address_type: 1,
        type: 1,
        initiator: 1,
        enc_size: 16,
        ediv: 0,
        rand: '0000000000000000',
        key: KEY_C,
      }],
      irks: [{ address: HEADSET, address_type: 0, key: KEY_D }],
      csrks: [{ address: HEADSET, address_type: 0, type: 0, key: KEY_E }],
    }),
    true,
  )
  assert.equal(await store.save_device({ address: HEADSET, name: 'Saved', paired: true, trusted: true }), true)
  assert.equal(await store.save_device({ address: PHONE, name: 'Phone', paired: true }), true)
  const ctx = await setup(store)
  ctx.mgmt.frames.length = 0
  const removed = await ctx.bus.invoke({
    path: '/org/bluez/hci0',
    interface: ADAPTER_IFACE,
    member: 'RemoveDevice',
    signature: 'o',
    body: [HEADSET_PATH],
  })
  assert.equal(removed.reply.type, 'method_return')
  assert.ok(ctx.mgmt.frames.some((frame) => frame.opcode === MGMT_OP.UNPAIR_DEVICE))
  assert.ok(ctx.mgmt.frames.some((frame) => frame.opcode === MGMT_OP.REMOVE_DEVICE))
  await ctx.advance(1)
  const keys = await store.load_keys()
  assert.deepEqual(keys.link_keys.map((entry) => entry.address), [PHONE])
  assert.equal(keys.irks.length, 0)
  assert.equal(keys.csrks.length, 0)
  assert.equal(keys.long_term_keys.length, 1)
  assert.equal(await store.load_device(HEADSET), null)
  const phone = await store.load_device(PHONE)
  assert.equal(phone.paired, true)
  const objects = await managed(ctx.bus)
  assert.equal(objects.has(HEADSET_PATH), false)
  assert.ok(objects.has(PHONE_PATH))

  ctx.mgmt.push_event(MGMT_EV.DEVICE_UNPAIRED, 0, addr_info(PHONE, 0))
  await ctx.advance(1)
  const after = await store.load_keys()
  assert.equal(after.link_keys.length, 0)
  assert.equal(after.long_term_keys.length, 0)
  ctx.service.stop()
  await cleanup(dir)
})
