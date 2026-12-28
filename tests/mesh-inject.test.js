// mesh-inject — keysym/keycode mapping, B-side event capture and A-side
// virtual master/XTest injection, all through injectable X connections.

import { test, assert } from 'test:runner'
import { MODIFIER_MASK, keymap_from_reply, keycode_for_keysym, keysym_for_keycode } from '../src/mesh/keys.js'
import { create_injector } from '../src/mesh/inject.js'
import { create_input_forwarder } from '../src/mesh/input.js'
import { concat, u8, u16, u32 } from 'rt:x11/wire.js'

const WINDOW = 'desktop-a/1/0x400001'
const XID = 0x400001
const ROOT = 0x7b
const XI_MAJOR = 130
const XTEST_MAJOR = 131
const QUERY_EXTENSION = 98
const GET_WINDOW_ATTRIBUTES = 3
const GET_KEYBOARD_MAPPING = 101
const XI_QUERY_VERSION = 47
const XI_CHANGE_HIERARCHY = 43
const XI_QUERY_DEVICE = 48
const XI_WARP_POINTER = 41
const XI_SET_FOCUS = 49
const XTEST_FAKE_INPUT = 2
const WARP_POINTER = 41
const SET_INPUT_FOCUS = 42
const GRAB_POINTER = 26
const UNGRAB_POINTER = 27

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const u16_at = (bytes, offset) => view(bytes).getUint16(offset, true)
const u32_at = (bytes, offset) => view(bytes).getUint32(offset, true)

const keymap_reply = () => {
  const values = [0x61, 0x41, 0x62, 0x42, 0x63, 0x43, 0x64, 0x44]
  const header = new Uint8Array(32)
  header[0] = 1
  header[1] = 2
  return concat([header, ...values.map((value) => u32(value))])
}

const device_bytes = (name, id, use, attachment) => {
  const encoded = new TextEncoder().encode(name)
  const padding = new Uint8Array((4 - (encoded.length & 3)) & 3)
  return concat([
    u16(id), u16(use), u16(attachment), u16(0), u16(encoded.length), u8(1), u8(0),
    encoded, padding,
  ])
}

const devices_reply = (devices) => {
  const header = new Uint8Array(32)
  header[0] = 1
  header.set(u16(devices.length), 8)
  return concat([header, ...devices.map((entry) => device_bytes(entry.name, entry.id, entry.use, entry.attachment ?? 0))])
}

const extension_reply = (name, xtest = true) => {
  const header = new Uint8Array(32)
  header[0] = 1
  if (name === 'XInputExtension') {
    header[8] = 1
    header[9] = XI_MAJOR
  }
  if (name === 'XTEST' && xtest === true) {
    header[8] = 1
    header[9] = XTEST_MAJOR
  }
  return header
}

const fake_inject_connection = ({
  xtest = true, master = true, dead_window = false, fail_send = null, fail_roundtrip = null,
} = {}) => {
  const sent = []
  const roundtrips = []
  const devices = []
  if (master) {
    devices.push({ name: 'Virtual core pointer', id: 2, use: 1, attachment: 3 })
    devices.push({ name: 'Virtual core keyboard', id: 3, use: 2, attachment: 2 })
  }
  const connection = {
    sent,
    roundtrips,
    fail_send,
    fail_roundtrip,
    async send(packet) {
      if (connection.fail_send !== null) throw connection.fail_send
      sent.push(packet)
      if (packet[0] === XI_MAJOR && packet[1] === XI_CHANGE_HIERARCHY) {
        const name_length = u16_at(packet, 12)
        const name = new TextDecoder().decode(packet.subarray(16, 16 + name_length))
        if (master) {
          devices.push({ name, id: 10, use: 1, attachment: 11 })
          devices.push({ name, id: 11, use: 2, attachment: 10 })
        }
        return null
      }
      return packet.length
    },
    async roundtrip(packet) {
      roundtrips.push(packet)
      if (connection.fail_roundtrip !== null && connection.fail_roundtrip(packet) === true) {
        throw new Error('roundtrip failed')
      }
      const opcode = packet[0]
      if (opcode === QUERY_EXTENSION) {
        const length = u16_at(packet, 4)
        const name = new TextDecoder().decode(packet.subarray(8, 8 + length))
        return extension_reply(name, xtest)
      }
      if (opcode === XI_MAJOR) {
        if (packet[1] === XI_QUERY_VERSION) {
          const reply = new Uint8Array(32)
          reply[0] = 1
          reply.set(u16(2), 8)
          reply.set(u16(4), 10)
          return reply
        }
        if (packet[1] === XI_QUERY_DEVICE) return devices_reply(devices)
      }
      if (opcode === GET_WINDOW_ATTRIBUTES) {
        if (dead_window) return Uint8Array.of(0)
        const reply = new Uint8Array(44)
        reply[0] = 1
        reply[26] = 2
        return reply
      }
      if (opcode === GET_KEYBOARD_MAPPING) return keymap_reply()
      const reply = new Uint8Array(32)
      reply[0] = 1
      return reply
    },
    packets(opcode, minor = null) {
      return [...sent, ...roundtrips].filter((packet) => packet[0] === opcode && (minor === null || packet[1] === minor))
    },
  }
  return connection
}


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

  const shifted = await injector.inject({ kind: 'key', window: WINDOW, keysym: 0x42, pressed: false, modifiers: MODIFIER_MASK.SHIFT })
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
    connection: fake_inject_connection(), host: 'desktop-a', display: ':1',
    is_shared: new Set(['desktop-a/1/0x999999']),
  })
  const shared_failure = await rejected_shared.inject({ kind: 'motion', window: WINDOW, x: 1, y: 2 })
  assert.equal(shared_failure.ok, false)
  assert.ok(shared_failure.errors[0].includes('not shared'))

  const dead = create_injector({
    connection: fake_inject_connection({ dead_window: true }), host: 'desktop-a', display: ':1',
  })
  const destroyed = await dead.inject({ kind: 'motion', window: WINDOW, x: 1, y: 2 })
  assert.equal(destroyed.ok, false)
  assert.ok(destroyed.errors[0].includes('destroyed'))

  const no_xtest = create_injector({
    connection: fake_inject_connection({ xtest: false }), host: 'desktop-a', display: ':1',
  })
  const unavailable = await no_xtest.inject({ kind: 'button', window: WINDOW, button: 1, pressed: true })
  assert.equal(unavailable.ok, false)
  assert.ok(unavailable.errors[0].includes('XTEST'))

  const no_master = create_injector({
    connection: fake_inject_connection({ master: false }), host: 'desktop-a', display: ':1',
    virtual_master: true, allow_fallback: false,
  })
  const master_failure = await no_master.inject({ kind: 'motion', window: WINDOW, x: 1, y: 2 })
  assert.equal(master_failure.ok, false)
  assert.ok(master_failure.errors[0].includes('virtual master'))

  const failing = fake_inject_connection()
  const failing_injector = create_injector({ connection: failing, host: 'desktop-a', display: ':1', virtual_master: false })
  await failing_injector.init()
  failing.fail_send = new Error('xtest closed')
  const send_failure = await failing_injector.inject({ kind: 'button', window: WINDOW, button: 1, pressed: true })
  assert.equal(send_failure.ok, false)
  assert.ok(send_failure.errors[0].includes('xtest closed'))
  assert.equal(failing_injector.injected().length, 0)

  assert.ok(create_injector({}) instanceof Error)
})

const fake_forward_connection = ({ status = 0, pump_events = [] } = {}) => {
  const sent = []
  const roundtrips = []
  return {
    sent,
    roundtrips,
    async send(packet) {
      sent.push(packet)
      return packet.length
    },
    async roundtrip(packet) {
      roundtrips.push(packet)
      const reply = new Uint8Array(32)
      reply[0] = 1
      reply[1] = status
      return reply
    },
    async pump() {
      return pump_events
    },
    packets(opcode) {
      return [...sent, ...roundtrips].filter((packet) => packet[0] === opcode)
    },
  }
}

const forwarder_keymap = () => keymap_from_reply(keymap_reply(), 8)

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
    kind: 'key', window: WINDOW, keysym: 0x61, pressed: true, modifiers: 0, keycode: 8,
  })
  const release = await forwarder.handle({ type: 3, window: XID, keycode: 8, state: MODIFIER_MASK.SHIFT })
  assert.equal(release.ok, true)
  assert.equal(sent[1].keysym, 0x41)
  assert.equal(sent[1].pressed, false)
  assert.equal(sent[1].modifiers, MODIFIER_MASK.SHIFT)

  const press = await forwarder.handle({ type: 4, window: XID, detail: 1, x: 10, y: 20, state: 0 })
  assert.equal(press.ok, true)
  assert.deepEqual(sent[2], {
    kind: 'button', window: WINDOW, button: 1, pressed: true, x: 10, y: 20, modifiers: 0,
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
    send_input: async () => { throw new Error('send failed') },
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
