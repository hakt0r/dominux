import { test, assert } from 'test:runner'
import { remove } from 'rt:io'
import { create_service } from '../src/bt/service.js'
import { create_rfkill } from '../src/bt/rfkill.js'
import { create_store, default_settings, keys_path } from '../src/bt/store.js'
import { decode_frame, encode_frame } from '../src/bt/mgmt/codec.js'
import { MGMT_EV, SETTINGS, parse_bdaddr } from '../src/bt/mgmt/events.js'
import { MGMT_OP } from '../src/bt/mgmt/ops.js'
import {
  ADAPTER_IFACE, BLUEZ_NAME, DEVICE_IFACE, OBJECT_MANAGER, PROPERTIES,
} from '../src/bt/dbus/names.js'

const ADAPTER = 'BC:76:70:1A:2B:3C'
const HEADSET = '11:22:33:44:55:66'
const PHONE = '33:44:55:66:77:88'
const HEADSET_PATH = '/org/bluez/hci0/dev_11_22_33_44_55_66'
const PHONE_PATH = '/org/bluez/hci0/dev_33_44_55_66_77_88'
const A2DP = '0000110b-0000-1000-8000-00805f9b34fb'
const KEY_A = '000102030405060708090a0b0c0d0e0f'
const KEY_B = '101112131415161718191a1b1c1d1e1f'
const KEY_C = '202122232425262728292a2b2c2d2e2f'
const KEY_D = '303132333435363738393a3b3c3d3e3f'
const KEY_E = 'a0a1a2a3a4a5a6a7a8a9aaabacadaeaf'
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
const addr_info = (address, type = 0) => Uint8Array.from([...parse_bdaddr(address), type])
const hex_bytes = (hex) => Uint8Array.from(hex.match(/../g).map((part) => Number.parseInt(part, 16)))
const dec_text = (bytes) => new TextDecoder().decode(bytes).replace(/\0+$/, '')

let counter = 0
const temp_dir = () => `/tmp/dominux-bt-bond-${Date.now()}-${counter++}`
const ignore = () => {}
const cleanup = (path) => remove(path, { recursive: true }).catch(ignore)

const matches = (rule, message) => {
  if (rule.type !== undefined && rule.type !== message.type) return false
  if (rule.path !== undefined && rule.path !== message.path) return false
  if (rule.interface !== undefined && rule.interface !== message.interface) return false
  if (rule.member !== undefined && rule.member !== message.member) return false
  return true
}

const create_bus = () => {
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

const info_payload = () => {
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

const create_mgmt = () => {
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
      return push_event(MGMT_EV.CMD_STATUS, frame.index, Uint8Array.of(frame.opcode & 0xff, (frame.opcode >> 8) & 0xff, 0))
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

const setup = async (store) => {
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

const push_link_key = (mgmt, address, keyHex, storeHint = true) =>
  mgmt.push_event(MGMT_EV.NEW_LINK_KEY, 0, Uint8Array.from([
    storeHint ? 1 : 0, ...addr_info(address, 0), 5, ...hex_bytes(keyHex), 4,
  ]))

const push_ltk = (mgmt, address, keyHex, storeHint = true) =>
  mgmt.push_event(MGMT_EV.NEW_LONG_TERM_KEY, 0, Uint8Array.from([
    storeHint ? 1 : 0, ...addr_info(address, 1), 1, 1, 16, 0x34, 0x12,
    0x88, 0x77, 0x66, 0x55, 0x44, 0x33, 0x22, 0x11, ...hex_bytes(keyHex),
  ]))

const push_irk = (mgmt, address, keyHex, storeHint = true) =>
  mgmt.push_event(MGMT_EV.NEW_IRK, 0, Uint8Array.from([
    storeHint ? 1 : 0, ...parse_bdaddr(HEADSET), ...addr_info(address, 1), ...hex_bytes(keyHex),
  ]))

const push_csrk = (mgmt, address, keyHex, storeHint = true) =>
  mgmt.push_event(MGMT_EV.NEW_CSRK, 0, Uint8Array.from([
    storeHint ? 1 : 0, ...addr_info(address, 0), 2, ...hex_bytes(keyHex),
  ]))

const managed = async (bus) => {
  const reply = await bus.invoke({ path: '/', interface: OBJECT_MANAGER, member: 'GetManagedObjects' })
  return reply.reply.body[0]
}

await test('startup loads persisted settings, keys before SET_POWERED and publishes stored devices', async () => {
  const dir = temp_dir()
  const store = create_store({ dir })
  assert.equal(await store.save_settings({
    ...default_settings(), powered: true, local_name: 'dominux', alias: 'Lab', discoverable_timeout: 90,
  }), true)
  assert.equal(await store.save_keys({
    version: 1,
    link_keys: [{ address: HEADSET, address_type: 0, type: 5, key: KEY_A, pin_len: 4 }],
    long_term_keys: [{
      address: PHONE, address_type: 1, type: 1, initiator: 1, enc_size: 16, ediv: 0x1234,
      rand: '1122334455667788', key: KEY_B,
    }],
    irks: [{ address: PHONE, address_type: 1, key: KEY_C }],
    csrks: [{ address: HEADSET, address_type: 0, type: 2, key: KEY_D }],
  }), true)
  assert.equal(await store.save_device({
    address: HEADSET, address_type: 0, name: 'SavedPhone', alias: 'My Phone', icon: 'phone',
    class: 0x00020c, paired: true, bonded: true, trusted: true, uuids: [A2DP],
  }), true)

  const ctx = await setup(store)
  const frames = ctx.mgmt.frames
  const at = (opcode) => frames.findIndex((frame) => frame.opcode === opcode)
  assert.deepEqual(frames.slice(0, 4).map((frame) => frame.opcode), [
    MGMT_OP.READ_VERSION, MGMT_OP.READ_COMMANDS, MGMT_OP.READ_INDEX_LIST, MGMT_OP.READ_INFO,
  ])
  for (const opcode of [
    MGMT_OP.SET_BONDABLE, MGMT_OP.SET_SSP, MGMT_OP.SET_SECURE_CONN, MGMT_OP.SET_LE, MGMT_OP.SET_BREDR,
    MGMT_OP.SET_CONNECTABLE, MGMT_OP.SET_IO_CAPABILITY, MGMT_OP.SET_LOCAL_NAME, MGMT_OP.SET_DEV_CLASS,
    MGMT_OP.LOAD_LINK_KEYS, MGMT_OP.LOAD_LONG_TERM_KEYS, MGMT_OP.LOAD_IRKS, MGMT_OP.SET_POWERED,
  ]) {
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
  assert.equal(await store.save_keys({
    version: 1,
    link_keys: [
      { address: HEADSET, address_type: 0, type: 5, key: KEY_A, pin_len: 4 },
      { address: PHONE, address_type: 0, type: 5, key: KEY_B, pin_len: 4 },
    ],
    long_term_keys: [{
      address: PHONE, address_type: 1, type: 1, initiator: 1, enc_size: 16, ediv: 0,
      rand: '0000000000000000', key: KEY_C,
    }],
    irks: [{ address: HEADSET, address_type: 0, key: KEY_D }],
    csrks: [{ address: HEADSET, address_type: 0, type: 0, key: KEY_E }],
  }), true)
  assert.equal(await store.save_device({ address: HEADSET, name: 'Saved', paired: true, trusted: true }), true)
  assert.equal(await store.save_device({ address: PHONE, name: 'Phone', paired: true }), true)
  const ctx = await setup(store)
  ctx.mgmt.frames.length = 0
  const removed = await ctx.bus.invoke({
    path: '/org/bluez/hci0', interface: ADAPTER_IFACE, member: 'RemoveDevice',
    signature: 'o', body: [HEADSET_PATH],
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
