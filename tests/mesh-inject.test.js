// mesh-inject — keysym/keycode mapping, B-side event capture and A-side
// virtual master/XTest injection, all through injectable X connections.
import { assert, test } from 'test:runner'
import { keycode_for_keysym, keymap_from_reply, keysym_for_keycode, MODIFIER_MASK } from '../src/mesh/keys.js'
import { create_injector } from '../src/mesh/inject.js'
import { create_input_forwarder } from '../src/mesh/input.js'
import { concat, u16, u32, u8 } from 'rt:x11/wire.js'
import {
  device_bytes,
  devices_reply,
  extension_reply,
  fake_forward_connection,
  fake_inject_connection,
  forwarder_keymap,
  GET_KEYBOARD_MAPPING,
  GET_WINDOW_ATTRIBUTES,
  GRAB_POINTER,
  keymap_reply,
  QUERY_EXTENSION,
  ROOT,
  SET_INPUT_FOCUS,
  u16_at,
  u32_at,
  UNGRAB_POINTER,
  view,
  WARP_POINTER,
  WINDOW,
  XI_CHANGE_HIERARCHY,
  XI_MAJOR,
  XI_QUERY_DEVICE,
  XI_QUERY_VERSION,
  XI_SET_FOCUS,
  XI_WARP_POINTER,
  XID,
  XTEST_FAKE_INPUT,
  XTEST_MAJOR,
} from './mesh-inject-helpers.js'
await test('keys module maps keycodes and keysyms in both shift levels', async () => {
  const keymap = keymap_from_reply(keymap_reply(), 8)
  assert.equal(keymap.per, 2)
  assert.deepEqual([...keymap.rows.keys()].sort((left, right) => left - right), [8, 9, 10, 11])
  assert.equal(keysym_for_keycode(keymap, 8, 0), 0x61)
  assert.equal(keysym_for_keycode(keymap, 8, MODIFIER_MASK.SHIFT), 0x41)
  assert.equal(keysym_for_keycode(keymap, 11, MODIFIER_MASK.SHIFT), 0x44)
  assert.equal(keysym_for_keycode(keymap, 99, 0), 0)
  assert.equal(keycode_for_keysym(keymap, 0x62, 0), 9)
  assert.equal(keycode_for_keysym(keymap, 0x42, MODIFIER_MASK.SHIFT), 9)
  assert.equal(keycode_for_keysym(keymap, 0x43, 0), 10)
  assert.equal(keycode_for_keysym(keymap, 0, 0), null)
  assert.equal(keycode_for_keysym(null, 0x61), null)
})
await test('injector creates a virtual master and maps keys, buttons, scroll, motion and focus', async () => {
  const connection = fake_inject_connection()
  const injector = create_injector({ connection, host: 'desktop-a', display: ':1' })
  assert.ok(!(injector instanceof Error))

  const moved = await injector.inject({ kind: 'motion', window: WINDOW, x: 1, y: 2 })
  assert.equal(moved.ok, true, JSON.stringify(moved.errors))
  assert.equal(moved.path, 'xi2')
  assert.equal(moved.kind, 'motion')
  const master = injector.virtual_master()
  assert.equal(master.pointer, 10)
  assert.equal(master.keyboard, 11)
  assert.equal(master.name, 'dominux mesh')
  assert.deepEqual(injector.extensions(), { xi: XI_MAJOR, xtest: XTEST_MAJOR })
  assert.equal(injector.keymap().rows.get(8)[0], 0x61)
  const hierarchy = connection.packets(XI_MAJOR, XI_CHANGE_HIERARCHY)
  assert.equal(hierarchy.length, 1)
  const warp = connection.packets(XI_MAJOR, XI_WARP_POINTER).at(-1)
  assert.equal(u32_at(warp, 8), XID)
  assert.equal(view(warp).getInt32(24, true), 65536)
  assert.equal(view(warp).getInt32(28, true), 2 * 65536)
  assert.equal(u16_at(warp, 32), 10)

  const pressed = await injector.inject({ kind: 'button', window: WINDOW, button: 1, pressed: true, x: 4, y: 5 })
  assert.equal(pressed.ok, true, JSON.stringify(pressed.errors))
  assert.equal(pressed.deviceid, 10)
  const button_warp = connection.packets(XI_MAJOR, XI_WARP_POINTER).at(-1)
  assert.equal(u32_at(button_warp, 8), XID)
  assert.equal(view(button_warp).getInt32(24, true), 4 * 65536)
  assert.equal(view(button_warp).getInt32(28, true), 5 * 65536)
  const fake = connection.packets(XTEST_MAJOR, XTEST_FAKE_INPUT).at(-1)
  assert.equal(fake[4], 4, 'ButtonPress')
  assert.equal(fake[5], 1)
  assert.equal(view(fake).getInt16(24, true), 0)
  assert.equal(view(fake).getInt16(26, true), 0)
  assert.equal(fake[35], 10, 'virtual pointer deviceid')

  const typed = await injector.inject({ kind: 'key', window: WINDOW, keysym: 0x61, pressed: true })
  assert.equal(typed.ok, true, JSON.stringify(typed.errors))
  assert.equal(typed.keycode, 8)
  assert.equal(typed.deviceid, 11)
  const key_packet = connection.packets(XTEST_MAJOR, XTEST_FAKE_INPUT).at(-1)
  assert.equal(key_packet[4], 2, 'KeyPress')
  assert.equal(key_packet[5], 8)
  assert.equal(key_packet[35], 11)

  const shifted = await injector.inject({
    kind: 'key',
    window: WINDOW,
    keysym: 0x42,
    pressed: false,
    modifiers: MODIFIER_MASK.SHIFT,
  })
  assert.equal(shifted.ok, true)
  assert.equal(shifted.keycode, 9)
  const fallback = await injector.inject({ kind: 'key', window: WINDOW, keysym: 0x9999, keycode: 42, pressed: true })
  assert.equal(fallback.ok, true)
  assert.equal(fallback.keycode, 42)

  const scrolled = await injector.inject({ kind: 'scroll', window: WINDOW, dx: 0, dy: 2, x: 6, y: 7 })
  assert.equal(scrolled.ok, true)
  const scroll_packets = connection.packets(XTEST_MAJOR, XTEST_FAKE_INPUT).slice(-4)
  assert.deepEqual(scroll_packets.map((packet) => packet[4]), [4, 5, 4, 5])
  assert.deepEqual(scroll_packets.map((packet) => packet[5]), [5, 5, 5, 5])
  assert.equal(injector.scroll_buttons(0, 40).length, 32)
  assert.deepEqual(injector.scroll_buttons(1, -1), [4, 7])

  const focused = await injector.inject({ kind: 'focus', window: WINDOW, focused: true })
  assert.equal(focused.ok, true)
  assert.equal(focused.path, 'xi2')
  const focus = connection.packets(XI_MAJOR, XI_SET_FOCUS).at(-1)
  assert.equal(u32_at(focus, 4), XID)
  assert.equal(u16_at(focus, 12), 11)
  const blurred = await injector.inject({ kind: 'focus', window: WINDOW, focused: false })
  assert.equal(blurred.ok, true)
  assert.equal(u32_at(connection.packets(XI_MAJOR, XI_SET_FOCUS).at(-1), 4), 0)
  assert.equal(injector.injected().length, 8)
  injector.clear()
  assert.equal(injector.injected().length, 0)
})
await test('injector falls back to core warp/focus and rejects failed or unsafe injections', async () => {
  const core = fake_inject_connection()
  const injector = create_injector({ connection: core, host: 'desktop-a', display: ':1', virtual_master: false })
  const moved = await injector.inject({ kind: 'motion', window: WINDOW, x: 3, y: 4 })
  assert.equal(moved.ok, true)
  assert.equal(moved.path, 'core')
  const warp = core.packets(WARP_POINTER).at(-1)
  assert.equal(u32_at(warp, 8), XID)
  assert.equal(view(warp).getInt16(20, true), 3)
  assert.equal(view(warp).getInt16(22, true), 4)
  const focused = await injector.inject({ kind: 'focus', window: WINDOW, focused: true })
  assert.equal(focused.ok, true)
  assert.equal(focused.path, 'core')
  const focus = core.packets(SET_INPUT_FOCUS).at(-1)
  assert.equal(u32_at(focus, 4), XID)
  const clicked = await injector.inject({ kind: 'button', window: WINDOW, button: 1, pressed: true })
  assert.equal(clicked.ok, true)
  assert.equal(clicked.deviceid, 0)
  assert.equal(core.packets(XTEST_MAJOR, XTEST_FAKE_INPUT).at(-1)[35], 0)

  const rejected_local = await injector.inject({ kind: 'motion', window: 'desktop-b/1/0x400001', x: 1, y: 2 })
  assert.equal(rejected_local.ok, false)
  assert.ok(rejected_local.errors[0].includes('not local'))
  const rejected_shared = create_injector({
    connection: fake_inject_connection(),
    host: 'desktop-a',
    display: ':1',
    is_shared: new Set(['desktop-a/1/0x999999']),
  })
  const shared_failure = await rejected_shared.inject({ kind: 'motion', window: WINDOW, x: 1, y: 2 })
  assert.equal(shared_failure.ok, false)
  assert.ok(shared_failure.errors[0].includes('not shared'))

  const dead = create_injector({
    connection: fake_inject_connection({ dead_window: true }),
    host: 'desktop-a',
    display: ':1',
  })
  const destroyed = await dead.inject({ kind: 'motion', window: WINDOW, x: 1, y: 2 })
  assert.equal(destroyed.ok, false)
  assert.ok(destroyed.errors[0].includes('destroyed'))

  const no_xtest = create_injector({
    connection: fake_inject_connection({ xtest: false }),
    host: 'desktop-a',
    display: ':1',
  })
  const unavailable = await no_xtest.inject({ kind: 'button', window: WINDOW, button: 1, pressed: true })
  assert.equal(unavailable.ok, false)
  assert.ok(unavailable.errors[0].includes('XTEST'))

  const no_master = create_injector({
    connection: fake_inject_connection({ master: false }),
    host: 'desktop-a',
    display: ':1',
    virtual_master: true,
    allow_fallback: false,
  })
  const master_failure = await no_master.inject({ kind: 'motion', window: WINDOW, x: 1, y: 2 })
  assert.equal(master_failure.ok, false)
  assert.ok(master_failure.errors[0].includes('virtual master'))

  const failing = fake_inject_connection()
  const failing_injector = create_injector({
    connection: failing,
    host: 'desktop-a',
    display: ':1',
    virtual_master: false,
  })
  await failing_injector.init()
  failing.fail_send = new Error('xtest closed')
  const send_failure = await failing_injector.inject({ kind: 'button', window: WINDOW, button: 1, pressed: true })
  assert.equal(send_failure.ok, false)
  assert.ok(send_failure.errors[0].includes('xtest closed'))
  assert.equal(failing_injector.injected().length, 0)

  assert.ok(create_injector({}) instanceof Error)
})
