import { assert, test } from 'test:runner'
import { chmod, mkdir, readDir, readFile, remove, rename, stat, writeFile } from 'rt:io'
import {
  create_store,
  default_settings,
  device_path,
  devices_path,
  DIR_MODE,
  empty_keys,
  FILE_MODE,
  keys_path,
  normalize_address,
  settings_path,
  validate_device,
  validate_keys,
  validate_settings,
} from '../src/bt/store.js'
import { decode_event, MGMT_EV, parse_bdaddr } from '../src/bt/mgmt/events.js'

const ADDR = 'AA:BB:CC:DD:EE:FF'
const ADDR2 = '11:22:33:44:55:66'
const KEY_HEX = '000102030405060708090a0b0c0d0e0f'
const KEY2_HEX = '101112131415161718191a1b1c1d1e1f'
const KEY = Uint8Array.from({ length: 16 }, (_, index) => index)
const KEY2 = Uint8Array.from({ length: 16 }, (_, index) => index + 16)
const B = (...values) => Uint8Array.from(values)
const addr_info = (address, type = 0) => [...parse_bdaddr(address), type]

let counter = 0
const the_null = () => null
const ignore = () => {}
const temp_dir = () => `/tmp/dominux-bt-store-${Date.now()}-${counter++}`
const mode_of = async (path) => (await stat(path)).mode & 0o777
const cleanup = (path) => remove(path, { recursive: true }).catch(ignore)
const leftovers = async (dir) =>
  (await Promise.resolve().then(() => readDir(dir)).catch(the_null) ?? [])
    .map((entry) => (typeof entry === 'string' ? entry : entry.name))
    .filter((name) => name.includes('.tmp-'))

await test('settings round-trip with defaults, validation and 0700/0600 permissions', async () => {
  const root = temp_dir()
  const store = create_store({ dir: root })
  assert.deepEqual(await store.load_settings(), default_settings())
  assert.equal(await store.save_settings({ ...default_settings(), powered: true, local_name: 'dominux' }), true)
  assert.equal(await mode_of(root), DIR_MODE)
  assert.equal(await mode_of(settings_path(root)), FILE_MODE)
  assert.deepEqual(await leftovers(root), [])
  const loaded = await store.load_settings()
  assert.equal(loaded.powered, true)
  assert.equal(loaded.local_name, 'dominux')
  assert.ok(validate_settings({ powered: 'yes' }) instanceof Error)
  assert.ok(await store.save_settings({ powered: 1 }) instanceof Error)
  assert.ok(await store.save_settings(null) instanceof Error)

  await writeFile(settings_path(root), '{')
  assert.ok((await store.load_settings()) instanceof Error)
  await writeFile(settings_path(root), JSON.stringify({ discoverable_timeout: 'fast' }))
  assert.ok((await store.load_settings()) instanceof Error)
  await cleanup(root)
})

await test('device save, load, list and remove round-trip with perms and validation', async () => {
  const root = temp_dir()
  const store = create_store({ dir: root })
  const device = {
    address: 'aa:bb:cc:dd:ee:ff',
    name: 'Headset',
    alias: 'WH-1000',
    icon: 'audio-headset',
    trusted: true,
    paired: true,
    blocked: false,
    class: 0x240418,
    address_type: 2,
    uuids: ['0000110b-0000-1000-8000-00805f9b34fb'],
  }
  assert.equal(await store.save_device(device), true)
  assert.equal(await mode_of(devices_path(root)), DIR_MODE)
  assert.equal(await mode_of(device_path(root, ADDR)), FILE_MODE)
  assert.deepEqual(await leftovers(root), [])
  const loaded = await store.load_device('aa:bb:cc:dd:ee:ff')
  assert.equal(loaded.address, ADDR)
  assert.equal(loaded.name, 'Headset')
  assert.equal(loaded.paired, true)
  assert.deepEqual(loaded.uuids, device.uuids)

  assert.equal(await store.save_device({ address: ADDR2, name: 'Mouse' }), true)
  assert.deepEqual(await store.list_devices(), [ADDR2, ADDR])
  assert.equal(await store.load_device(ADDR2).then((entry) => entry.name), 'Mouse')
  assert.equal(await store.remove_device(ADDR), true)
  assert.equal(await store.load_device(ADDR), null)
  assert.deepEqual(await store.list_devices(), [ADDR2])

  assert.ok((await store.load_device('bad')).message.includes('address'))
  assert.ok((await store.save_device({ address: ADDR, trusted: 'yes' })) instanceof Error)
  assert.ok((await store.save_device({ address: ADDR, uuids: [1] })) instanceof Error)
  assert.ok((await store.save_device({ name: 'missing address' })) instanceof Error)
  assert.ok(validate_device({ address: ADDR, address_type: 9 }) instanceof Error)
  assert.equal(normalize_address(' aa:bb:cc:dd:ee:ff '), ADDR)
  assert.equal(normalize_address('nope'), null)

  await writeFile(device_path(root, ADDR2), JSON.stringify({ address: ADDR, name: 'wrong file' }))
  assert.ok((await store.load_device(ADDR2)) instanceof Error)
  await writeFile(device_path(root, ADDR2), 'not json')
  assert.ok((await store.load_device(ADDR2)) instanceof Error)
  await cleanup(root)
})

await test('atomic writes chmod and rename a temporary file and keep the old one on rename failure', async () => {
  const root = temp_dir()
  await mkdir(root)
  const calls = []
  const trace = (name, fn) => async (...args) => {
    calls.push([name, ...args.map((arg) => (arg instanceof Uint8Array ? `bytes:${arg.length}` : arg))])
    return fn(...args)
  }
  const io = {
    chmod: trace('chmod', chmod),
    mkdir: trace('mkdir', mkdir),
    readDir: trace('readDir', readDir),
    readFile: trace('readFile', readFile),
    remove: trace('remove', remove),
    rename: trace('rename', rename),
    stat: trace('stat', stat),
    writeFile: trace('writeFile', writeFile),
  }
  const store = create_store({ dir: root, io })
  assert.equal(await store.save_settings({ powered: false }), true)
  const names = calls.map((entry) => entry[0])
  assert.deepEqual(names.slice(names.indexOf('writeFile'), names.indexOf('rename') + 1), [
    'writeFile',
    'chmod',
    'writeFile',
    'rename',
  ])
  assert.ok(calls.some((entry) => entry[0] === 'chmod' && entry[2] === FILE_MODE))

  calls.length = 0
  const failing = {
    ...io,
    rename: async () => {
      throw new Error('rename denied')
    },
  }
  const blocked = create_store({ dir: root, io: failing })
  const result = await blocked.save_settings({ powered: true })
  assert.ok(result instanceof Error)
  assert.equal((await store.load_settings()).powered, false)
  assert.deepEqual(await leftovers(root), [])
  await cleanup(root)
})

await test('keys round-trip, validate secrets and normalize hex fields', async () => {
  const root = temp_dir()
  const store = create_store({ dir: root })
  assert.deepEqual(await store.load_keys(), empty_keys())
  const keys = {
    version: 1,
    link_keys: [{ address: ADDR, address_type: 0, type: 5, key: KEY_HEX, pin_len: 4 }],
    long_term_keys: [{
      address: ADDR2,
      address_type: 1,
      type: 1,
      initiator: 1,
      enc_size: 16,
      ediv: 0x1234,
      rand: '1122334455667788',
      key: KEY2_HEX,
    }],
    irks: [{ address: ADDR2, address_type: 0, key: KEY_HEX }],
    csrks: [{ address: ADDR, address_type: 0, type: 2, key: KEY2_HEX }],
  }
  assert.equal(await store.save_keys(keys), true)
  assert.equal(await mode_of(keys_path(root)), FILE_MODE)
  assert.equal(await mode_of(root), DIR_MODE)
  assert.deepEqual(await store.load_keys(), keys)
  assert.deepEqual(await leftovers(root), [])

  assert.ok(validate_keys({ version: 2 }) instanceof Error)
  assert.ok(validate_keys({ link_keys: {} }) instanceof Error)
  assert.ok(validate_keys({ link_keys: [{ address: ADDR, key: '00ff' }] }) instanceof Error)
  assert.ok(validate_keys({ irks: [{ address: 'nope', key: KEY_HEX }] }) instanceof Error)
  assert.ok(
    validate_keys({ long_term_keys: [{ address: ADDR, address_type: 0, key: KEY_HEX, rand: 'zz' }] }) instanceof Error,
  )
  const leaked = validate_keys({ link_keys: [{ address: ADDR, address_type: 0, type: 0, pin_len: 999, key: KEY_HEX }] })
  assert.ok(leaked instanceof Error)
  assert.ok(!leaked.message.includes(KEY_HEX))
  await writeFile(keys_path(root), JSON.stringify({ link_keys: [{ address: ADDR, key: 'short' }], version: 1 }))
  assert.ok((await store.load_keys()) instanceof Error)
  await cleanup(root)
})

await test('key events persist only when store_hint is set and merge by identity', async () => {
  const root = temp_dir()
  const store = create_store({ dir: root })
  const link_event = decode_event(MGMT_EV.NEW_LINK_KEY, 0, B(1, ...addr_info(ADDR), 5, ...KEY, 4))
  const ignored = await store.apply_key_event({ ...link_event, store_hint: false })
  assert.deepEqual(ignored, { stored: false, kind: 'link_keys', keys: null })
  assert.equal((await store.load_keys()).link_keys.length, 0)
  assert.equal(await readFile(keys_path(root)).catch(the_null), null)

  const stored = await store.apply_key_event(link_event)
  assert.equal(stored.stored, true)
  assert.equal(stored.kind, 'link_keys')
  assert.deepEqual(stored.keys.link_keys, [
    { address: ADDR, address_type: 0, type: 5, key: KEY_HEX, pin_len: 4 },
  ])
  assert.equal(await mode_of(keys_path(root)), FILE_MODE)
  const raw = await readFile(keys_path(root), { encoding: 'utf8' })
  assert.ok(raw.includes(KEY_HEX))
  assert.ok(raw.includes(ADDR))

  const replacement = decode_event(MGMT_EV.NEW_LINK_KEY, 0, B(1, ...addr_info(ADDR), 5, ...KEY2, 4))
  await store.apply_key_event(replacement)
  const ltk_event = decode_event(
    MGMT_EV.NEW_LONG_TERM_KEY,
    0,
    B(1, ...addr_info(ADDR2, 1), 1, 1, 16, 0x34, 0x12, 0x88, 0x77, 0x66, 0x55, 0x44, 0x33, 0x22, 0x11, ...KEY),
  )
  const ltk = await store.apply_key_event(ltk_event)
  assert.equal(ltk.keys.long_term_keys[0].rand, '1122334455667788')
  assert.equal(ltk.keys.long_term_keys[0].key, KEY_HEX)
  const irk_event = decode_event(MGMT_EV.NEW_IRK, 0, B(1, ...parse_bdaddr(ADDR2), ...addr_info(ADDR), ...KEY2))
  const irk = await store.apply_key_event(irk_event)
  assert.equal(irk.keys.irks[0].address, ADDR)
  assert.equal(irk.keys.irks[0].key, KEY2_HEX)
  const csrk_event = decode_event(MGMT_EV.NEW_CSRK, 0, B(1, ...addr_info(ADDR), 2, ...KEY2))
  const csrk = await store.apply_key_event(csrk_event)
  assert.equal(csrk.keys.csrks[0].type, 2)

  const final = await store.load_keys()
  assert.deepEqual(final.link_keys.map((entry) => entry.key), [KEY2_HEX])
  assert.equal(final.long_term_keys.length, 1)
  assert.equal(final.irks.length, 1)
  assert.equal(final.csrks.length, 1)
  assert.ok((await store.apply_key_event({ event: MGMT_EV.NEW_SETTINGS })) instanceof Error)
  assert.ok((await store.apply_key_event(null)) instanceof Error)
  assert.equal(await store.save_keys({ version: 1, link_keys: [{ address: ADDR, key: KEY }] }), true)
  assert.equal((await store.load_keys()).link_keys[0].key, KEY_HEX)
  await cleanup(root)
})
