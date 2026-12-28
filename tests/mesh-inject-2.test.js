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
await test('input forwarder maps keysyms, grabs the pointer and emits protocol input', async () => {
  const connection = fake_forward_connection()
  const sent = []
  const forwarder = create_input_forwarder({
    connection,
    keymap: forwarder_keymap(),
    window_of: (window) => (window === XID ? WINDOW : null),
    send_input: async (metadata) => {
      sent.push(metadata)
      return { ok: true }
    },
  })
  assert.equal(await forwarder.handle({ type: 6, window: 0x99, x: 1, y: 2 }), null, 'unknown windows are ignored')

  const key = await forwarder.handle({ type: 2, window: XID, keycode: 8, state: 0 })
  assert.equal(key.ok, true)
  assert.deepEqual(sent[0], {
    kind: 'key',
    window: WINDOW,
    keysym: 0x61,
    pressed: true,
    modifiers: 0,
    keycode: 8,
  })
  const release = await forwarder.handle({ type: 3, window: XID, keycode: 8, state: MODIFIER_MASK.SHIFT })
  assert.equal(release.ok, true)
  assert.equal(sent[1].keysym, 0x41)
  assert.equal(sent[1].pressed, false)
  assert.equal(sent[1].modifiers, MODIFIER_MASK.SHIFT)

  const press = await forwarder.handle({ type: 4, window: XID, detail: 1, x: 10, y: 20, state: 0 })
  assert.equal(press.ok, true)
  assert.deepEqual(sent[2], {
    kind: 'button',
    window: WINDOW,
    button: 1,
    pressed: true,
    x: 10,
    y: 20,
    modifiers: 0,
  })
  const grab = connection.packets(GRAB_POINTER)
  assert.equal(grab.length, 1)
  assert.equal(u32_at(grab[0], 4), XID)
  assert.equal(forwarder.grab_active(), true)
  assert.deepEqual(forwarder.pressed_buttons(), [1])
  await forwarder.handle({ type: 4, window: XID, detail: 3, x: 11, y: 21, state: 0 })
  assert.equal(connection.packets(GRAB_POINTER).length, 1, 'only one grab while buttons are held')
  assert.deepEqual(forwarder.pressed_buttons(), [1, 3])
  await forwarder.handle({ type: 5, window: XID, detail: 1, x: 12, y: 22, state: 0 })
  assert.equal(forwarder.grab_active(), true)
  assert.equal(connection.packets(UNGRAB_POINTER).length, 0)
  await forwarder.handle({ type: 5, window: XID, detail: 3, x: 13, y: 23, state: 0 })
  assert.equal(forwarder.grab_active(), false)
  assert.equal(connection.packets(UNGRAB_POINTER).length, 1)

  const scroll = await forwarder.handle({ type: 4, window: XID, detail: 4, x: 5, y: 6, state: 0 })
  assert.equal(scroll.ok, true)
  assert.equal(sent.at(-1).kind, 'scroll')
  assert.equal(sent.at(-1).dy, -1)
  assert.equal(await forwarder.handle({ type: 5, window: XID, detail: 4, x: 5, y: 6, state: 0 }), null)
  await forwarder.handle({ type: 4, window: XID, detail: 5, x: 5, y: 6, state: 0 })
  assert.equal(sent.at(-1).dy, 1)
  await forwarder.handle({ type: 4, window: XID, detail: 6, x: 5, y: 6, state: 0 })
  assert.equal(sent.at(-1).dx, -1)
  await forwarder.handle({ type: 4, window: XID, detail: 7, x: 5, y: 6, state: 0 })
  assert.equal(sent.at(-1).dx, 1)

  const motion = await forwarder.handle({ type: 6, window: XID, x: 7, y: 8, state: 0 })
  assert.equal(motion.ok, true)
  assert.equal(sent.at(-1).kind, 'motion')
  const focus = await forwarder.handle({ type: 9, window: XID, state: 0 })
  assert.equal(focus.ok, true)
  assert.deepEqual(sent.at(-1), { kind: 'focus', window: WINDOW, focused: true, modifiers: 0 })
  const blur = await forwarder.handle({ type: 10, window: XID, state: 0 })
  assert.equal(blur.ok, true)
  assert.equal(sent.at(-1).focused, false)
  assert.equal(forwarder.forwarded().length, sent.length)
})
await test('input forwarder reports grab/send failures and supports disabled scroll', async () => {
  const refused_connection = fake_forward_connection({ status: 1 })
  const refused = create_input_forwarder({
    connection: refused_connection,
    keymap: forwarder_keymap(),
    window_of: () => WINDOW,
    send_input: async () => ({ ok: true }),
  })
  const rejected = await refused.handle({ type: 4, window: XID, detail: 1, x: 1, y: 2, state: 0 })
  assert.equal(rejected.ok, false)
  assert.ok(rejected.errors[0].includes('refused'))
  assert.equal(refused.grab_active(), false)
  assert.deepEqual(refused.pressed_buttons(), [])

  const throwing = create_input_forwarder({
    connection: fake_forward_connection(),
    keymap: forwarder_keymap(),
    window_of: () => WINDOW,
    send_input: async () => {
      throw new Error('send failed')
    },
    scroll_buttons: false,
  })
  const failed = await throwing.handle({ type: 6, window: XID, x: 1, y: 2, state: 0 })
  assert.equal(failed.ok, false)
  assert.ok(failed.errors[0].includes('send failed'))
  assert.equal(throwing.forwarded().length, 0)

  const disabled = create_input_forwarder({
    connection: fake_forward_connection(),
    keymap: forwarder_keymap(),
    window_of: () => WINDOW,
    send_input: async () => ({ ok: true }),
    scroll_buttons: false,
  })
  const button = await disabled.handle({ type: 4, window: XID, detail: 4, x: 1, y: 2, state: 0 })
  assert.equal(button.ok, true)
  assert.equal(button.metadata.kind, 'button')
  assert.equal(button.metadata.button, 4)

  const pumped = create_input_forwarder({
    connection: fake_forward_connection({
      pump_events: [{ type: 6, window: XID, x: 9, y: 10, state: 0 }],
    }),
    keymap: forwarder_keymap(),
    window_of: () => WINDOW,
  })
  const result = await pumped.pump()
  assert.equal(result.ok, true)
  assert.equal(result.results.length, 1)
  assert.equal(pumped.forwarded()[0].kind, 'motion')
  assert.equal(pumped.forwarded()[0].x, 9)
  assert.equal(pumped.forwarded()[0].window, WINDOW)
})
await test('an input-only connection without a keymap still forwards keycodes as keysyms', async () => {
  const forwarder = create_input_forwarder({
    keymap: { per: 0, first: 8, rows: new Map() },
    window_of: () => WINDOW,
    send_input: async () => ({ ok: true }),
  })
  const result = await forwarder.handle({ type: 2, window: XID, keycode: 38, state: 0 })
  assert.equal(result.ok, true)
  assert.equal(result.metadata.keysym, 38)
  assert.equal(result.metadata.keycode, 38)
  assert.equal(result.metadata.pressed, true)
})
