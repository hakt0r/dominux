// evdev-vt — the VT keyboard isolation (KDSKBMODE K_OFF) and X-style
// Ctrl+Alt+Fn switching. Super(Mod4)+arrows must reach an i3-style passive
// grab and never trigger a VT switch.

import { assert, test } from 'test:runner'
import { grab_key } from 'rt:x11/server/grabs.js'
import { EV_KEY, EV_SYN, SYN_REPORT } from '../src/backend/evdev_events.js'
import { create_vt_control, vt_target } from '../src/backend/evdev_vt.js'
import { open_input } from '../src/backend/evdev.js'
import { open_client } from './wire.js'
import { make_node, make_shim } from './fixtures/evdev-shim.js'

const MOD4 = 0x40
const KDGKBMODE = 0x4b44
const KDSKBMODE = 0x4b45
const VT_ACTIVATE = 0x5606
const K_OFF = 0x04
const K_UNICODE = 0x03
const SUPER_L = 125
const LEFT_ARROW = 105
const LEFT_CTRL = 29
const LEFT_ALT = 56
const F2 = 60
const X_LEFT = 113
const X_F2 = 68
const KEYCODE_LEFT_META = 125

const keys = (...codes) => new Set(codes)
const key = (code, value) => ({ type: EV_KEY, code, value })
const frame = (node, events) => node.push(...events, { type: EV_SYN, code: SYN_REPORT, value: 0 })

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const key_events = (client) =>
  client.out
    .filter((bytes) => bytes[0] === 2 || bytes[0] === 3)
    .map((bytes) => ({ type: bytes[0], keycode: bytes[1] }))

const setup = async () => {
  const shim = make_shim()
  const path = '/dev/input/event7'
  const node = make_node({
    name: 'USB Keyboard',
    key_cap: [30, SUPER_L, LEFT_ARROW, LEFT_CTRL, LEFT_ALT, F2],
  })
  shim.add_node(path, node)
  const switches = []
  const vt = {
    active: true,
    closed: false,
    switch_to: async (target) => switches.push(target),
    close: async () => {
      vt.closed = true
    },
  }
  const input = await open_input({ shim, list_paths: () => [path], rescan_ms: 10000, vt })
  const { state, client } = open_client()
  const root = state.resources.get(state.screen.root)
  root.mapped = true
  client.out.length = 0
  return { node, input, state, client, vt, switches }
}

await test('vt_target binds only Ctrl+Alt+F1..F12 and never arrows', () => {
  assert.equal(vt_target(keys(29, 56), 59), 1, 'left Ctrl+Alt+F1 is VT 1')
  assert.equal(vt_target(keys(97, 100), 68), 10, 'right Ctrl+Alt+F10 is VT 10')
  assert.equal(vt_target(keys(29, 56), 87), 11, 'F11 is VT 11')
  assert.equal(vt_target(keys(97, 100), 88), 12, 'F12 is VT 12')
  assert.equal(vt_target(keys(LEFT_ARROW, LEFT_CTRL, LEFT_ALT), LEFT_ARROW), 0, 'arrows are never VT binds')
  assert.equal(vt_target(keys(KEYCODE_LEFT_META), LEFT_ARROW), 0, 'Super+Left is not a VT bind')
  assert.equal(vt_target(keys(KEYCODE_LEFT_META, LEFT_ARROW), LEFT_ARROW), 0, 'Super+Left stays an X key')
  assert.equal(vt_target(keys(29), 60), 0, 'Ctrl alone does not switch')
  assert.equal(vt_target(keys(56), 60), 0, 'Alt alone does not switch')
  assert.equal(vt_target(keys(29, 56), 30), 0, 'a letter with Ctrl+Alt does not switch')
})

await test('create_vt_control sets K_OFF, switches VTs and restores the saved mode', async () => {
  const calls = []
  const io = async (fd, request, value) => {
    calls.push([request, value])
    return 0
  }
  const shim = { close: async (fd) => (calls.push(['close', fd]), 0) }
  const control = await create_vt_control({
    shim,
    opener: async () => ({ fd: 12, active: 1 }),
    ioctl: async () => io,
    read_mode: async () => K_UNICODE,
  })
  assert.equal(control.active, true, 'the console was taken over')
  assert.deepEqual(calls, [[KDSKBMODE, K_OFF]], 'the keymap is disabled on the VT')
  await control.switch_to(3)
  assert.deepEqual(calls.at(-1), [VT_ACTIVATE, 3], 'Ctrl+Alt+Fn asks the kernel for the target VT')
  await control.close()
  assert.deepEqual(calls.slice(-2), [[KDSKBMODE, K_UNICODE], ['close', 12]], 'the console mode and fd are restored')
})

await test('create_vt_control still sets K_OFF when the saved mode cannot be read', async () => {
  const calls = []
  const io = async (fd, request, value) => (calls.push([request, value]), 0)
  const shim = { close: async (fd) => (calls.push(['close', fd]), 0) }
  const control = await create_vt_control({
    shim,
    opener: async () => ({ fd: 12, active: 1 }),
    ioctl: async () => io,
    read_mode: async () => -1,
  })
  assert.equal(control.active, true, 'a failed KDGKBMODE must not skip the K_OFF takeover')
  assert.deepEqual(calls, [[KDSKBMODE, K_OFF]])
  await control.close()
  assert.deepEqual(calls.slice(-2), [[KDSKBMODE, 1], ['close', 12]], 'restores the default K_XLATE mode')
})

await test('the real mode reader reads KDGKBMODE through a pointer buffer', async () => {
  const value = new Uint8Array(4)
  new DataView(value.buffer).setInt32(0, K_UNICODE, true)
  const ioctl_requests = []
  const shim = {
    alloc: async () => 0x1000,
    free: async () => 0,
    ioctl: async (_fd, request) => (ioctl_requests.push(request), 0),
    read_bytes: async () => value,
    errno: () => 0,
    strerror: async () => 'ok',
    close: async () => 0,
  }
  const control = await create_vt_control({
    shim,
    opener: async () => ({ fd: 12, active: 1 }),
    ioctl: async () => async () => 0,
  })
  assert.equal(control.active, true, 'a readable mode lets the takeover proceed')
  assert.equal(ioctl_requests[0], KDGKBMODE, 'the previous keyboard mode is read via a pointer argument')
  await control.close()
})

await test('create_vt_control is inert without a console and when K_OFF fails', async () => {
  const calls = []
  const shim = {
    close: async (fd) => (calls.push(['close', fd]), 0),
    errno: () => 1,
    strerror: () => 'EPERM',
  }
  const idle = await create_vt_control({ shim, opener: async () => null, ioctl: async () => null })
  assert.equal(idle.active, false, 'no console means no VT control')
  assert.deepEqual(calls, [], 'nothing was touched')

  const failed = await create_vt_control({
    shim,
    opener: async () => ({ fd: 9, active: 1 }),
    ioctl: async () => async () => -1,
  })
  assert.equal(failed.active, false, 'a refused mode ioctl leaves VT handling off')
  assert.deepEqual(calls, [['close', 9]], 'the helper fd is closed')
})

await test('Super(Mod4)+Left reaches an i3-style passive grab without a VT switch', async () => {
  const { node, input, state, client, switches } = await setup()
  grab_key(state, { client, window: state.screen.root, code: X_LEFT, modifiers: MOD4 })
  frame(node, [key(SUPER_L, 1), key(LEFT_ARROW, 1), key(LEFT_ARROW, 0), key(SUPER_L, 0)])
  await input.drain(state)
  assert.deepEqual(key_events(client), [
    { type: 2, keycode: X_LEFT },
    { type: 3, keycode: X_LEFT },
  ], 'the Mod4+Left grab sees the press and release')
  assert.deepEqual(switches, [], 'no VT switch path ran')
})

await test('Ctrl+Alt+F2 asks the kernel for VT 2 and swallows the F2 key', async () => {
  const { node, input, state, client, switches, vt } = await setup()
  frame(node, [key(LEFT_CTRL, 1), key(LEFT_ALT, 1), key(F2, 1)])
  await input.drain(state)
  assert.deepEqual(switches, [2], 'exactly one VT_ACTIVATE for VT 2')
  frame(node, [key(F2, 0), key(LEFT_ALT, 0), key(LEFT_CTRL, 0)])
  await input.drain(state)
  assert.equal(
    key_events(client).some((event) => event.keycode === X_F2),
    false,
    'neither the F2 press nor its release reaches clients',
  )
  await input.close()
  assert.equal(vt.closed, true, 'closing input restores the console keyboard')
})
