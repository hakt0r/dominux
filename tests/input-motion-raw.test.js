// input-motion-raw — XI2 Motion valuators are root-relative and RawMotion
// carries the unclamped relative device deltas.

import { assert, test } from 'test:runner'
import { XINPUT, XINPUT_EVENT } from 'rt:x11/server/protocol/xinput.js'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { create_window } from 'rt:x11/server/windows.js'
import { button, motion } from '../src/server/input.js'
import { create_device, motion_event, translate } from '../src/backend/evdev_events.js'
import { named_body, open_client, request, send, u16, u32 } from './wire.js'

const ALL_MASTER = 1
const MASTER_POINTER = 2
const SLOT = 65536
const MOTION = 1 << 6
const ENTER = 1 << 7
const LEAVE = 1 << 8
const RAW_BUTTON_PRESS = 1 << 15
const RAW_MOTION = 1 << 17
const REL_X = 0
const REL_Y = 1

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

const pick = (client, type) => client.out.find((bytes) => evtype(bytes) === type)

const relative_mouse = () =>
  create_device({
    width: 1920,
    height: 1080,
    caps: { pointer: true, buttons: 1, left: true, relative: true },
  })

const rel = (device, code, value) => translate(device, { type: 2, code, value, sec: 0, usec: 0 })

const setup = () => {
  const { state, client } = open_client()
  const major = major_of(state, client)
  const window = add_window(state, client, client.base | 0x200, { x: 100, y: 50, width: 400, height: 300 })
  select(state, client, major, window.id, MOTION | ENTER | LEAVE | RAW_MOTION | RAW_BUTTON_PRESS)
  state.input.pointer.x = 110
  state.input.pointer.y = 70
  client.out.length = 0
  return { state, client }
}

await test('evdev relative motion preserves raw dx/dy through to RawMotion', () => {
  const { state, client } = setup()
  const device = relative_mouse()
  rel(device, REL_X, 12)
  rel(device, REL_Y, -7)
  const moved = motion_event(device, state.input.pointer, 5)
  assert.equal(moved.dx, 12, 'the device delta is carried on the motion event')
  assert.equal(moved.dy, -7, 'both axes carry their raw delta')
  motion(state, moved.x, moved.y, moved.dx, moved.dy)
  assert.equal(state.input.pointer.x, 122, 'the pointer still moves')
  assert.equal(state.input.pointer.y, 63, 'the pointer still moves on y')

  const event = pick(client, XINPUT_EVENT.Motion)
  assert.ok(event !== undefined, 'the client sees XI2 Motion')
  const m = view(event)
  assert.equal(m.getInt32(40, true), 22 * SLOT, 'event_x stays window-relative')
  assert.equal(m.getInt32(88, true), 122, 'valuator 0 is the root x, not window x')
  assert.equal(m.getInt32(96, true), 63, 'valuator 1 is the root y, not window y')

  const raw = pick(client, XINPUT_EVENT.RawMotion)
  assert.ok(raw !== undefined, 'the client sees XI2 RawMotion')
  const r = view(raw)
  assert.equal(raw.length, 68, 'one mask word and four FP3232 values')
  assert.equal(r.getUint32(32, true), 3, 'both axes are named')
  assert.equal(r.getInt32(36, true), 12, 'processed valuator x is the delta')
  assert.equal(r.getInt32(44, true), -7, 'processed valuator y is the delta')
  assert.equal(r.getInt32(52, true), 12, 'raw_values x is the unclamped delta')
  assert.equal(r.getInt32(60, true), -7, 'raw_values y is the unclamped delta')
})

await test('RawMotion keeps the delta when the pointer is clamped at the screen edge', () => {
  const { state, client } = setup()
  state.input.pointer.x = 0
  state.input.pointer.y = 0
  client.out.length = 0
  const device = relative_mouse()
  rel(device, REL_X, -25)
  const moved = motion_event(device, state.input.pointer, 6)
  assert.equal(moved.x, 0, 'the pointer clamps at the left edge')
  assert.equal(moved.dx, -25, 'the raw delta is not clamped')
  motion(state, moved.x, moved.y, moved.dx, moved.dy)
  assert.equal(state.input.pointer.x, 0, 'the pointer stays on screen')

  const raw = pick(client, XINPUT_EVENT.RawMotion)
  assert.ok(raw !== undefined, 'the client sees XI2 RawMotion')
  const r = view(raw)
  assert.equal(r.getInt32(52, true), -25, 'raw_values x keeps the edge overrun')
  assert.equal(r.getInt32(60, true), 0, 'raw_values y is unchanged')
})

await test('a RawButtonPress carries no motion valuators', () => {
  const { state, client } = setup()
  button(state, 1, true)
  const raw = pick(client, XINPUT_EVENT.RawButtonPress)
  assert.ok(raw !== undefined, 'the raw button event arrives')
  const r = view(raw)
  assert.equal(raw.length, 32, 'no valuator words on a raw button event')
  assert.equal(r.getUint32(16, true), 1, 'detail is the button')
  assert.equal(r.getUint16(10, true), MASTER_POINTER, 'deviceid is the master pointer')
})
