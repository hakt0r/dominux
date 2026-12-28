import { assert, test } from 'test:runner'
import { isPointer, pointer, pointerHandle, readMemory } from 'rt:ffi'
import {
  BT_ABI_VERSION,
  BT_LIBRARY,
  BT_SYMBOLS,
  candidate_libraries,
  DXBT,
  open_bt_backend,
} from '../src/backend/bt.js'

const MISSING = '/nonexistent/dominux/libdominux-bt.so.1'
const the_error = (error) => error
const env_of = (values) => (name) => (name in values ? values[name] : null)

const fake_lib = ({ abi = BT_ABI_VERSION, fd_result = 0 } = {}) => {
  const closed = []
  const lib = {
    closed,
    symbol: async (name) => ({
      call: async (...args) => {
        if (name === 'dxbt_abi') return abi
        if (name === 'dxbt_error') return pointer(0)
        if (name === 'dxbt_fd') return fd_result
        if (name === 'dxbt_start') return 0
        if (name === 'dxbt_stop') return undefined
        return 0
      },
    }),
    close: async () => {
      closed.push(true)
    },
    callback: async () => pointer(0),
  }
  return lib
}

await test('missing library through DOMINUX_BT_LIB degrades to null without throwing', async () => {
  const attempted = []
  const load = async (path) => {
    attempted.push(path)
    throw new Error(`cannot open ${path}`)
  }
  const get_env = env_of({ DOMINUX_BT_LIB: MISSING })
  const result = await open_bt_backend({ get_env, load })
  assert.equal(result, null)
  assert.deepEqual(attempted, [MISSING])
  assert.equal(await open_bt_backend({ library: MISSING, load }), null)
})

await test('candidate_libraries prefers the override and otherwise includes dirs and dev names', async () => {
  const override = await candidate_libraries({ get_env: env_of({ DOMINUX_BT_LIB: MISSING }) })
  assert.deepEqual(override, [MISSING])

  const defaulted = await candidate_libraries({
    get_env: env_of({ DOMINUX_NATIVE_LIB_DIR: '/opt/dominux/lib' }),
  })
  assert.ok(defaulted.includes(`/opt/dominux/lib/${BT_LIBRARY}`))
  assert.ok(defaulted.includes('libdominux-bt.so.1'))
  assert.ok(defaulted.includes('native/bt/libdominux-bt.so.1'))
  assert.ok(defaulted.includes('projects/dominux/native/bt/libdominux-bt.so.1'))
  assert.equal(new Set(defaulted).size, defaulted.length)
})

await test('open_bt_backend reports an ABI mismatch as an Error and closes the library', async () => {
  const lib = fake_lib({ abi: BT_ABI_VERSION + 1 })
  const opened = await open_bt_backend({ library: '/fake/libdominux-bt.so.1', load: async () => lib })
  assert.ok(opened instanceof Error)
  assert.match(opened.message, /ABI mismatch/)
  assert.equal(lib.closed.length, 1)
})

await test('open_bt_backend returns typed wrappers and maps negative codes to errors', async () => {
  const lib = fake_lib({ fd_result: DXBT.NO_LIB })
  const opened = await open_bt_backend({ library: '/fake/libdominux-bt.so.1', load: async () => lib })
  assert.ok(!(opened instanceof Error), opened?.message)
  assert.equal(opened.lib, lib)
  assert.equal(await opened.start(), null)
  assert.equal(await opened.stop(), null)
  const fd = await opened.fd()
  assert.ok(fd instanceof Error)
  assert.equal(fd.code, DXBT.NO_LIB)
  assert.equal(await opened.unwatch(1).then((value) => value), null)
  assert.equal(typeof opened.mgmt_send, 'function')
  assert.equal(typeof opened.hidp_add, 'function')
  assert.equal(typeof opened.uhid_create, 'function')
  assert.equal(typeof opened.uhid_destroy, 'function')
  assert.equal(typeof opened.events, 'function')
  assert.equal(typeof opened.abi, 'function')
  assert.equal(typeof opened.media_set_volume, 'function')
  await opened.unload()
  assert.equal(lib.closed.length, 1)
})

await test('a missing symbol resolves to an Error and closes the library', async () => {
  const lib = fake_lib()
  const closed = []
  lib.symbol = async (name) => {
    if (name === 'dxbt_hidp_add') throw new Error('missing symbol')
    return {
      call: async () => (name === 'dxbt_abi' ? BT_ABI_VERSION : 0),
    }
  }
  lib.close = async () => {
    closed.push(true)
  }
  const opened = await open_bt_backend({ library: '/fake/libdominux-bt.so.1', load: async () => lib })
  assert.ok(opened instanceof Error)
  assert.match(opened.message, /dxbt_hidp_add/)
  assert.equal(closed.length, 1)
})

await test('all candidates failing resolves to null', async () => {
  const attempted = []
  const result = await open_bt_backend({
    get_env: env_of({}),
    load: (path) => {
      attempted.push(path)
      return Promise.reject(new Error('missing'))
    },
  }).catch(the_error)
  assert.equal(result, null)
  assert.ok(attempted.length >= 5)
})

await test('BT_SYMBOLS names only dxbt_* exports and includes the event ring and uhid destroy', () => {
  for (const [key, [name, signature]] of Object.entries(BT_SYMBOLS)) {
    assert.ok(name.startsWith('dxbt_'), `${key} uses a dxbt_ name`)
    assert.equal(typeof signature, 'string')
  }
  assert.deepEqual(BT_SYMBOLS.abi, ['dxbt_abi', 'i32()'])
  assert.deepEqual(BT_SYMBOLS.events, ['dxbt_events', 'i32(ptr,i32)'])
  assert.deepEqual(BT_SYMBOLS.uhid_destroy, ['dxbt_uhid_destroy', 'i32(i32)'])
  assert.deepEqual(BT_SYMBOLS.hidp_add, ['dxbt_hidp_add', 'i32(i32,i32,ptr,i64,str,i32,i32,i32,i32)'])
})

await test('built libdominux-bt.so.1 drives lifecycle, events, snapshot and error text', async () => {
  const opened = await open_bt_backend()
  if (opened === null) return
  assert.ok(!(opened instanceof Error), opened?.message)
  assert.equal(await opened.abi(), BT_ABI_VERSION)
  assert.equal(await opened.start(), null)
  const fd = await opened.fd()
  assert.equal(typeof fd, 'number')
  assert.ok(fd >= 0)
  const dispatched = await opened.dispatch(0)
  assert.equal(typeof dispatched, 'number')
  assert.ok(dispatched >= 0)
  assert.ok(Array.isArray(await opened.events(8)))
  assert.ok(await opened.snapshot() > 0)
  const buffer = await opened.buffer()
  assert.ok(isPointer(buffer) && pointerHandle(buffer) !== 0)
  const bytes = await readMemory(buffer, 48)
  assert.ok(new TextDecoder().decode(bytes).includes('"abi":1'))
  assert.equal(await opened.error(), '')
  const caps = await opened.audio_caps()
  assert.ok(caps instanceof Error)
  assert.equal(caps.code, DXBT.UNSUPPORTED)
  const missing = await opened.unwatch(12345)
  assert.ok(missing instanceof Error)
  assert.equal(missing.code, DXBT.NO_DEVICE)
  const uhid = await opened.uhid_open()
  if (uhid instanceof Error) {
    assert.ok([DXBT.NO_DEVICE, DXBT.PERM, DXBT.UNSUPPORTED, DXBT.IO].includes(uhid.code))
  } else {
    assert.equal(await opened.uhid_close(uhid), null)
  }
  assert.equal(await opened.stop(), null)
  await opened.unload()
})
