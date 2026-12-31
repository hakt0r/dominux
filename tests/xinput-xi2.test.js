// xinput-xi2 — the XI2 device-event wire format a GTK4/Chrome toolkit parses,
// and the rule that a grab owns the device even for clients that only select
// XI2 masks. The byte offsets come straight from XI2proto.h's xXIDeviceEvent.

import { assert, test } from 'test:runner'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { XINPUT, XINPUT_EVENT } from 'rt:x11/server/protocol/xinput.js'
import { XTEST } from 'rt:x11/server/protocol/xtest.js'
import { button, key, motion } from '../src/server/input.js'
import { grab_keyboard } from 'rt:x11/server/grabs.js'
import { create_window, set_event_mask } from 'rt:x11/server/windows.js'
import { create_client, receive } from '../src/server/connection.js'
import { named_body, open_client, request, send, setup_request, u16, u32 } from './wire.js'

const ALL_MASTER = 1
const MASTER_POINTER = 2
const MASTER_KEYBOARD = 3
const SLAVE_POINTER = 4
const SLOT = 65536

const PRESS = 1 << 4
const RELEASE = 1 << 5
const MOTION = 1 << 6
const ENTER = 1 << 7
const LEAVE = 1 << 8
const KEY_PRESS = 1 << 2
const KEY_RELEASE = 1 << 3
const CoreEventMask = Object.freeze({ KeyPress: 1 << 0, KeyRelease: 1 << 1 })

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const evtype = (bytes) => view(bytes).getUint16(8, true)

const major_of = (state, client) =>
  send(state, client, request(CORE.QueryExtension, 0, named_body('XInputExtension'))).bytes[9]

const mask_entry = (deviceid, mask) => [...u16(deviceid), ...u16(1), ...u32(mask)]

const select = (state, client, major, window, mask) =>
  send(
    state,
    client,
    request(major, XINPUT.XISelectEvents, [...u32(window), ...u16(1), ...u16(0), ...mask_entry(ALL_MASTER, mask)]),
  )

const add_window = (state, client, id, box) => {
  const record = create_window(state, client, state.resources.get(state.screen.root), id, {
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    borderWidth: 0,
    depth: 24,
    windowClass: 1,
    visual: state.screen.rootVisual,
    attributes: {},
  })
  record.mapped = true
  return record
}

const add_focus = (state, major) => {
  const owner = create_client(state, 0, 'focus')
  receive(state, owner, setup_request())
  owner.out.length = 0
  const window = add_window(state, owner, owner.base | 0x300, { x: 0, y: 0, width: 200, height: 100 })
  state.input.keyboard.focus = window.id
  select(state, owner, major, window.id, KEY_PRESS | KEY_RELEASE)
  return { owner, window }
}

const pick = (client, type) => client.out.find((bytes) => evtype(bytes) === type)

await test('a GTK4-style XI2 ButtonPress carries device, button mask and window coords', () => {
  const { state, client } = open_client()
  const major = major_of(state, client)
  const window = add_window(state, client, client.base | 0x200, { x: 100, y: 50, width: 320, height: 200 })
  select(state, client, major, window.id, PRESS | RELEASE | MOTION | ENTER | LEAVE)
  state.input.pointer.x = 110
  state.input.pointer.y = 70

  button(state, 1, true)
  const press = pick(client, XINPUT_EVENT.ButtonPress)
  assert.ok(press !== undefined, 'the press is delivered to the XI2-only client')
  const p = view(press)
  assert.equal(press[0], 35, 'GenericEvent')
  assert.equal(press[1], major, 'the extension opcode')
  assert.equal(press.length, 84, 'one button word, no valuators')
  assert.equal(p.getUint32(4, true), 13, 'length in 4-byte units past the header')
  assert.equal(p.getUint16(10, true), MASTER_POINTER, 'the master pointer is the device')
  assert.equal(p.getUint32(16, true), 1, 'detail is the X button')
  assert.equal(p.getUint32(20, true), state.screen.root, 'root window')
  assert.equal(p.getUint32(24, true), window.id, 'the selected event window')
  assert.equal(p.getUint32(28, true), 0, 'no child')
  assert.equal(p.getInt32(32, true), 110 * SLOT, 'root x is FP1616')
  assert.equal(p.getInt32(36, true), 70 * SLOT, 'root y is FP1616')
  assert.equal(p.getInt32(40, true), 10 * SLOT, 'event x is window-relative FP1616')
  assert.equal(p.getInt32(44, true), 20 * SLOT, 'event y is window-relative FP1616')
  assert.equal(p.getUint16(48, true), 1, 'one button-mask word')
  assert.equal(p.getUint16(50, true), 0, 'no valuator words on a button event')
  assert.equal(p.getUint16(52, true), SLAVE_POINTER, 'sourceid names the slave')
  assert.equal(p.getUint32(56, true), 0, 'no flags')
  assert.equal(p.getUint32(80, true), 0, 'ButtonPress carries the pre-press mask')

  button(state, 1, false)
  const release = pick(client, XINPUT_EVENT.ButtonRelease)
  assert.ok(release !== undefined, 'the release follows')
  assert.equal(view(release).getUint32(80, true), 2, 'ButtonRelease carries button 1 as bit 1')
})

await test('a GTK4 client is told the pointer entered before the click', () => {
  const { state, client } = open_client()
  const major = major_of(state, client)
  const window = add_window(state, client, client.base | 0x200, { x: 40, y: 30, width: 120, height: 80 })
  select(state, client, major, window.id, PRESS | ENTER | LEAVE)
  state.input.pointer.x = 45
  state.input.pointer.y = 35

  button(state, 1, true)
  const enter = pick(client, XINPUT_EVENT.Enter)
  assert.ok(enter !== undefined, 'an Enter precedes the button event')
  assert.ok(client.out.indexOf(enter) < client.out.indexOf(pick(client, XINPUT_EVENT.ButtonPress)), 'Enter comes first')
  const e = view(enter)
  assert.equal(enter.length, 76, 'one button-mask word, no valuator words')
  assert.equal(e.getUint32(4, true), 11, 'length in 4-byte units')
  assert.equal(e.getUint16(10, true), MASTER_POINTER, 'the master pointer is the device')
  assert.equal(e.getUint32(24, true), window.id, 'the window entered')
  assert.equal(e.getInt32(40, true), 5 * SLOT, 'event x is window-relative')
  assert.equal(enter[48], 1, 'same screen')
  assert.equal(enter[49], 1, 'focus follows the pointer')
  assert.equal(e.getUint16(50, true), 1, 'one button-mask word')
  assert.equal(e.getUint32(72, true), 0, 'the crossing precedes the press, so no button is held yet')
})

await test('an XI2 Leave carries the button mask GPUI indexes at buttons[0]', () => {
  const { state, client } = open_client()
  const major = major_of(state, client)
  const window = add_window(state, client, client.base | 0x200, { x: 40, y: 30, width: 120, height: 80 })
  select(state, client, major, window.id, PRESS | ENTER | LEAVE)
  state.input.pointer.x = 45
  state.input.pointer.y = 35
  button(state, 1, true)
  client.out.length = 0

  motion(state, 500, 500)
  const leave = pick(client, XINPUT_EVENT.Leave)
  assert.ok(leave !== undefined, 'the pointer left the window')
  const l = view(leave)
  assert.equal(leave.length, 76, 'the Leave has a button word')
  assert.equal(l.getUint16(50, true), 1, 'buttons_len is one 4-byte unit, never zero')
  assert.equal(l.getUint32(72, true), 2, 'the held button is reported as XI2 bit 1')
})

await test('an XI2 Motion always carries a non-empty valuator mask with both axes', () => {
  const { state, client } = open_client()
  const major = major_of(state, client)
  const window = add_window(state, client, client.base | 0x200, { x: 0, y: 0, width: 400, height: 300 })
  select(state, client, major, window.id, MOTION)
  state.input.pointer.x = 60
  state.input.pointer.y = 70
  client.out.length = 0

  motion(state, 100, 120)
  const event = pick(client, XINPUT_EVENT.Motion)
  assert.ok(event !== undefined, 'the client sees the motion')
  const m = view(event)
  assert.equal(event.length, 104, 'one button word, one valuator word and two axes')
  assert.equal(m.getUint32(4, true), 18, 'length in 4-byte units')
  assert.equal(m.getUint16(48, true), 1, 'one button-mask word')
  assert.equal(m.getUint16(50, true), 1, 'one valuator-mask word, never zero')
  assert.equal(m.getUint32(84, true), 3, 'valuator_mask[0] names both axes')
  assert.equal(m.getUint32(84, true) & 3, 3, 'GPUI reads valuator_mask[0] & 3')
})

await test('XTest fake motion reaches XI2 clients with the same valuator mask', () => {
  const { state, client } = open_client()
  const major = major_of(state, client)
  const window = add_window(state, client, client.base | 0x200, { x: 0, y: 0, width: 400, height: 300 })
  select(state, client, major, window.id, MOTION)
  client.out.length = 0
  const xtest = send(state, client, request(CORE.QueryExtension, 0, named_body('XTEST'))).bytes[9]
  const body = [
    6,
    0,
    0,
    0,
    ...u32(0),
    ...u32(state.screen.root),
    ...u32(0),
    ...u32(0),
    ...u16(150),
    ...u16(160),
    ...u32(0),
    ...u32(0),
  ]
  receive(state, client, request(xtest, XTEST.FakeInput, body))
  const event = pick(client, XINPUT_EVENT.Motion)
  assert.ok(event !== undefined, 'XTest motion is delivered as XI2 Motion')
  assert.equal(view(event).getUint16(50, true), 1, 'one valuator word')
  assert.equal(view(event).getUint32(84, true) & 3, 3, 'both axes are named')
})

await test('XIWarpPointer reads dst_x/dst_y, not the source rectangle', () => {
  const { state, client } = open_client()
  const major = major_of(state, client)
  const body = [
    ...u32(0),
    ...u32(state.screen.root),
    ...u32(0),
    ...u32(0),
    ...u16(50),
    ...u16(60),
    ...u32(300 * SLOT),
    ...u32(220 * SLOT),
    ...u16(MASTER_POINTER),
    ...u16(0),
  ]
  send(state, client, request(major, XINPUT.XIWarpPointer, body))
  assert.equal(state.input.pointer.x, 300, 'dst_x is the FP1616 field after the source rectangle')
  assert.equal(state.input.pointer.y, 220, 'dst_y follows dst_x')
})

await test('XIQueryPointer replies with the XI2 layout instead of a BadRequest', () => {
  const { state, client } = open_client()
  const major = major_of(state, client)
  const window = add_window(state, client, client.base | 0x200, { x: 10, y: 20, width: 100, height: 50 })
  state.input.pointer.x = 30
  state.input.pointer.y = 40
  state.input.pointer.buttons = 0
  const body = [...u32(window.id), ...u32(0), ...u16(MASTER_POINTER), ...u16(0)]
  const reply = send(state, client, request(major, XINPUT.XIQueryPointer, body)).bytes
  assert.equal(reply[0], 1, 'a reply, not an error')
  assert.equal(reply.length, 60, 'root, child, four FP1616, mods, group and one button word')
  const r = view(reply)
  assert.equal(r.getUint32(4, true), 7, 'length in 4-byte units past the header')
  assert.equal(r.getUint32(8, true), state.screen.root, 'root window')
  assert.equal(r.getUint32(12, true), 0, 'no child')
  assert.equal(r.getInt32(24, true), 20 * SLOT, 'window x is the pointer x minus the window origin')
  assert.equal(r.getInt32(28, true), 20 * SLOT, 'window y is the pointer y minus the window origin')
  assert.equal(r.getUint16(34, true), 1, 'one button-mask word')
  assert.equal(r.getUint32(48, true), 0, 'effective modifiers')
  assert.equal(r.getUint32(56, true), 0, 'no buttons held')
})

await test('a key during an XI2 keyboard grab is delivered only to the grab owner', () => {
  const { state, client } = open_client()
  const major = major_of(state, client)
  const focus = add_focus(state, major)
  const body = [
    ...u32(state.screen.root),
    ...u32(0),
    ...u32(0),
    ...u16(MASTER_KEYBOARD),
    1,
    1,
    1,
    0,
    ...u16(1),
    ...u32(KEY_PRESS),
  ]
  send(state, client, request(major, XINPUT.XIGrabDevice, body))
  assert.equal(state.input.grabs.keyboard.client, client, 'XIGrabDevice installs the keyboard grab')

  key(state, 40, true)
  assert.equal(focus.owner.out.length, 0, 'the XI2 focus client sees no duplicate')
  const press = pick(client, XINPUT_EVENT.KeyPress)
  assert.ok(press !== undefined, 'the grab owner saw an XI2 press')
  const p = view(press)
  assert.equal(p.getUint16(10, true), MASTER_KEYBOARD, 'the grab event device is the master keyboard')
  assert.equal(p.getUint16(16, true), 40, 'detail is the X keycode')
  assert.equal(p.getUint16(52, true), 5, 'sourceid is the slave keyboard')
  assert.equal(p.getUint32(24, true), state.screen.root, 'the grab window is the event window')
})

await test('a core owner-events keyboard grab does not leak the key to the XI2 focus', () => {
  const { state, client } = open_client()
  const major = major_of(state, client)
  const focus = add_focus(state, major)
  grab_keyboard(state, {
    client,
    window: state.screen.root,
    ownerEvents: true,
    pointerMode: 1,
    keyboardMode: 1,
    time: 0,
  })

  key(state, 40, true)
  assert.equal(focus.owner.out.length, 0, 'dmenu-style grabs suppress XI2 delivery to the old focus')
  assert.ok(client.out.some((bytes) => bytes[0] === 2 && bytes[1] === 40), 'the grab owner saw the core press')
})

// Xorg stops core delivery to a client once that client selects XI2 for the
// device; a toolkit that gets both types of the same press types it twice.
await test('a client selecting XI2 key events receives no duplicate core press', () => {
  const { state, client } = open_client()
  const major = major_of(state, client)
  const window = add_window(state, client, client.base | 0x500, { x: 0, y: 0, width: 200, height: 100 })
  set_event_mask(window, client, CoreEventMask.KeyPress | CoreEventMask.KeyRelease)
  select(state, client, major, window.id, KEY_PRESS | KEY_RELEASE)
  state.input.keyboard.focus = window.id
  client.out.length = 0

  key(state, 40, true)
  assert.equal(client.out.filter((bytes) => bytes[0] === 2).length, 0, 'no core KeyPress alongside the XI2 one')
  assert.ok(pick(client, XINPUT_EVENT.KeyPress) !== undefined, 'the XI2 KeyPress still arrives')
})

await test('a client without an XI2 selection still receives core key events', () => {
  const { state, client } = open_client()
  const window = add_window(state, client, client.base | 0x501, { x: 0, y: 0, width: 200, height: 100 })
  set_event_mask(window, client, CoreEventMask.KeyPress | CoreEventMask.KeyRelease)
  state.input.keyboard.focus = window.id
  client.out.length = 0

  key(state, 40, true)
  assert.equal(client.out.filter((bytes) => bytes[0] === 2).length, 1, 'a plain Xlib client keeps its core press')
})
