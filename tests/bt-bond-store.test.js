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
await test('startup loads persisted settings, keys before SET_POWERED and publishes stored devices', async () => {
  const dir = temp_dir()
  const store = create_store({ dir })
  assert.equal(
    await store.save_settings({
      ...default_settings(),
      powered: true,
      local_name: 'dominux',
      alias: 'Lab',
      discoverable_timeout: 90,
    }),
    true,
  )
  assert.equal(
    await store.save_keys({
      version: 1,
      link_keys: [{ address: HEADSET, address_type: 0, type: 5, key: KEY_A, pin_len: 4 }],
      long_term_keys: [{
        address: PHONE,
        address_type: 1,
        type: 1,
        initiator: 1,
        enc_size: 16,
        ediv: 0x1234,
        rand: '1122334455667788',
        key: KEY_B,
      }],
      irks: [{ address: PHONE, address_type: 1, key: KEY_C }],
      csrks: [{ address: HEADSET, address_type: 0, type: 2, key: KEY_D }],
    }),
    true,
  )
  assert.equal(
    await store.save_device({
      address: HEADSET,
      address_type: 0,
      name: 'SavedPhone',
      alias: 'My Phone',
      icon: 'phone',
      class: 0x00020c,
      paired: true,
      bonded: true,
      trusted: true,
      uuids: [A2DP],
    }),
    true,
  )

  const ctx = await setup(store)
  const frames = ctx.mgmt.frames
  const at = (opcode) => frames.findIndex((frame) => frame.opcode === opcode)
  assert.deepEqual(frames.slice(0, 4).map((frame) => frame.opcode), [
    MGMT_OP.READ_VERSION,
    MGMT_OP.READ_COMMANDS,
    MGMT_OP.READ_INDEX_LIST,
    MGMT_OP.READ_INFO,
  ])
  for (
    const opcode of [
      MGMT_OP.SET_BONDABLE,
      MGMT_OP.SET_SSP,
      MGMT_OP.SET_SECURE_CONN,
      MGMT_OP.SET_LE,
      MGMT_OP.SET_BREDR,
      MGMT_OP.SET_CONNECTABLE,
      MGMT_OP.SET_IO_CAPABILITY,
      MGMT_OP.SET_LOCAL_NAME,
      MGMT_OP.SET_DEV_CLASS,
      MGMT_OP.LOAD_LINK_KEYS,
      MGMT_OP.LOAD_LONG_TERM_KEYS,
      MGMT_OP.LOAD_IRKS,
      MGMT_OP.SET_POWERED,
    ]
  ) {
    assert.ok(at(opcode) > 0, `missing opcode 0x${opcode.toString(16)}`)
  }
  assert.equal(frames.filter((frame) => frame.opcode === MGMT_OP.ADD_UUID).length, 4)
  assert.ok(at(MGMT_OP.LOAD_LINK_KEYS) < at(MGMT_OP.LOAD_LONG_TERM_KEYS))
  assert.ok(at(MGMT_OP.LOAD_LONG_TERM_KEYS) < at(MGMT_OP.LOAD_IRKS))
  assert.ok(at(MGMT_OP.LOAD_IRKS) < at(MGMT_OP.SET_POWERED))
  assert.ok(at(MGMT_OP.SET_IO_CAPABILITY) < at(MGMT_OP.SET_POWERED))
  assert.equal(frames[at(MGMT_OP.SET_LOCAL_NAME)].payload[0], 'd'.charCodeAt(0))
  assert.ok(dec_text(frames[at(MGMT_OP.SET_LOCAL_NAME)].payload).startsWith('dominux'))
  assert.equal(frames[at(MGMT_OP.SET_IO_CAPABILITY)].payload[0], 4)
  assert.equal(frames[at(MGMT_OP.SET_POWERED)].payload[0], 1)
  const link = frames[at(MGMT_OP.LOAD_LINK_KEYS)]
  assert.equal(link.payload[0], 0)
  assert.equal(link.payload[1] | (link.payload[2] << 8), 1)
  assert.deepEqual([...link.payload.slice(11, 27)], [...hex_bytes(KEY_A)])
  assert.equal(link.payload[27], 4)
  const ltk = frames[at(MGMT_OP.LOAD_LONG_TERM_KEYS)]
  assert.equal(ltk.payload[0] | (ltk.payload[1] << 8), 1)
  assert.deepEqual([...ltk.payload.slice(22, 38)], [...hex_bytes(KEY_B)])
  const irk = frames[at(MGMT_OP.LOAD_IRKS)]
  assert.equal(irk.payload[0] | (irk.payload[1] << 8), 1)
  assert.deepEqual([...irk.payload.slice(9, 25)], [...hex_bytes(KEY_C)])

  const objects = await managed(ctx.bus)
  const stored = objects.get(HEADSET_PATH).get(DEVICE_IFACE)
  assert.deepEqual(stored.get('Name'), v('s', 'SavedPhone'))
  assert.deepEqual(stored.get('Alias'), v('s', 'My Phone'))
  assert.deepEqual(stored.get('Icon'), v('s', 'phone'))
  assert.deepEqual(stored.get('Paired'), v('b', true))
  assert.deepEqual(stored.get('Bonded'), v('b', true))
  assert.deepEqual(stored.get('Trusted'), v('b', true))
  assert.deepEqual(stored.get('Connected'), v('b', false))
  assert.deepEqual(stored.get('ServicesResolved'), v('b', false))
  assert.deepEqual(stored.get('UUIDs'), v('as', [A2DP]))
  ctx.service.stop()
  await cleanup(dir)
})
