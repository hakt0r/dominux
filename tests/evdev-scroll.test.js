// evdev-scroll — hi-res wheel accumulation, resolution-independent touchpad
// scroll and XI2 Motion scroll valuators matching the Scroll classes.

import { assert, test } from 'test:runner'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { XINPUT, XINPUT_EVENT } from 'rt:x11/server/protocol/xinput.js'
import {
  create_device,
  EV_ABS,
  EV_REL,
  gesture_events,
  REL_HWHEEL,
  REL_HWHEEL_HI_RES,
  REL_WHEEL,
  REL_WHEEL_HI_RES,
  translate,
} from '../src/backend/evdev_events.js'
import { attach_evdev } from '../src/server/devices.js'
import { scroll } from '../src/server/input.js'
import { open_client, request, send, u16, u32 } from './wire.js'

const ABS_MT_SLOT = 0x2f
const ABS_MT_POSITION_X = 0x35
const ABS_MT_POSITION_Y = 0x36
const ABS_MT_TRACKING_ID = 0x39
const ALL_DEVICES = 0

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const fp3232 = (v, offset) => v.getInt32(offset, true) + v.getUint32(offset + 4, true) / 0x100000000
const named_body = (name) => {
  const bytes = [...new TextEncoder().encode(name)]
  return [...u16(bytes.length), ...u16(0), ...bytes]
}
const major_of = (state, client) =>
  send(state, client, request(CORE.QueryExtension, 0, named_body('XInputExtension'))).bytes[9]

const mouse = () =>
  create_device({
    width: 1280,
    height: 800,
    caps: {
      pointer: true,
      left: true,
      relative: true,
      wheel: true,
      hwheel: true,
      wheelHiRes: true,
      hwheelHiRes: true,
      buttonCount: 5,
    },
  })

const rel = (device, code, value) => translate(device, { type: EV_REL, code, value, sec: 0, usec: 0 })

const pressed_buttons = (events) =>
  events.filter((event) => event.type === 'button' && event.pressed).map((event) => event.button)

const scroll_vertical = (events) =>
  events.filter((event) => event.type === 'scroll').reduce((sum, event) => sum + event.vertical, 0)

await test('REL_WHEEL_HI_RES accumulates 40x3 into one detent and keeps the remainder', () => {
  const device = mouse()
  const first = rel(device, REL_WHEEL_HI_RES, 40)
  const second = rel(device, REL_WHEEL_HI_RES, 40)
  const third = rel(device, REL_WHEEL_HI_RES, 40)
  assert.deepEqual(
    [first, second, third].map(scroll_vertical),
    [-40, -40, -40],
    'fractional X-sign valuator deltas are preserved',
  )
  assert.deepEqual(
    [...pressed_buttons([...first, ...second]), ...pressed_buttons(third)],
    [4],
    'one detent after 120 wheel-up units',
  )
  const fourth = rel(device, REL_WHEEL_HI_RES, 40)
  assert.deepEqual(pressed_buttons(fourth), [], '40 more units stay below the next detent')
  assert.equal(device.wheelV, -40, 'the remainder is kept in X-sign units')
  const fifth = rel(device, REL_WHEEL_HI_RES, 80)
  assert.deepEqual(pressed_buttons(fifth), [4], 'the remaining 120 units complete the next detent')
  assert.equal(rel(device, REL_WHEEL, 1).length, 0, 'legacy wheel events are ignored when hi-res is present')
})

await test('hi-res horizontal wheel emits scroll valuators and preserves legacy buttons', () => {
  const device = mouse()
  const right = rel(device, REL_HWHEEL_HI_RES, 120)
  assert.equal(scroll_vertical(right), 0)
  assert.equal(right.find((event) => event.type === 'scroll').horizontal, 120)
  assert.deepEqual(pressed_buttons(right), [7], 'positive horizontal is button 7')
  const left = rel(device, REL_HWHEEL_HI_RES, -120)
  assert.deepEqual(pressed_buttons(left), [6], 'negative horizontal is button 6')
  assert.equal(rel(device, REL_HWHEEL, 1).length, 0)
})

const pad = (width, height) =>
  create_device({
    width,
    height,
    abs: {
      x: { minimum: 0, maximum: 1481, value: 694 },
      y: { minimum: 0, maximum: 911, value: 467 },
      xCode: ABS_MT_POSITION_X,
      yCode: ABS_MT_POSITION_Y,
      mt: true,
      tracking: true,
    },
    caps: { pointer: true, touch: true, left: true },
  })

const ev = (type, code, value) => ({ type, code, value, sec: 0, usec: 0 })
const feed = (device, events) => {
  for (const event of events) translate(device, event)
}

const two_finger_contact = (device) => {
  feed(device, [
    ev(EV_ABS, ABS_MT_SLOT, 0),
    ev(EV_ABS, ABS_MT_TRACKING_ID, 1),
    ev(EV_ABS, ABS_MT_POSITION_X, 600),
    ev(EV_ABS, ABS_MT_POSITION_Y, 400),
    ev(EV_ABS, ABS_MT_SLOT, 1),
    ev(EV_ABS, ABS_MT_TRACKING_ID, 2),
    ev(EV_ABS, ABS_MT_POSITION_X, 800),
    ev(EV_ABS, ABS_MT_POSITION_Y, 400),
  ])
}

const two_finger_move = (device, dx, dy) => {
  feed(device, [
    ev(EV_ABS, ABS_MT_SLOT, 0),
    ev(EV_ABS, ABS_MT_POSITION_X, 600 + dx),
    ev(EV_ABS, ABS_MT_POSITION_Y, 400 + dy),
    ev(EV_ABS, ABS_MT_SLOT, 1),
    ev(EV_ABS, ABS_MT_POSITION_X, 800 + dx),
    ev(EV_ABS, ABS_MT_POSITION_Y, 400 + dy),
  ])
}

const physical_scroll = (width, height) => {
  const device = pad(width, height)
  two_finger_contact(device)
  gesture_events(device, 10)
  two_finger_move(device, 0, 300)
  const events = gesture_events(device, 20)
  return {
    detents: events.filter((event) => event.type === 'button' && event.pressed && event.button === 5).length,
    vertical: events.filter((event) => event.type === 'scroll').reduce((sum, event) => sum + event.vertical, 0),
  }
}

await test('the same physical touchpad delta yields the same detents at different screen scales', () => {
  const small = physical_scroll(1280, 800)
  const large = physical_scroll(2880, 1800)
  assert.ok(small.detents > 0, 'the gesture produced detents')
  assert.equal(small.detents, large.detents, 'screen scale does not change the detent count')
  assert.equal(small.vertical, large.vertical, 'the fractional valuator delta is resolution independent')
  assert.equal(small.vertical, 300 * 1.25, 'the valuator delta is in raw device units times sensitivity')
})

const scroll_classes = (reply) => {
  const v = view(reply)
  const nameLength = v.getUint16(40, true)
  const numClasses = v.getUint16(38, true)
  let offset = (44 + nameLength + 3) & ~3
  const entries = []
  for (let index = 0; index < numClasses; index++) {
    const type = v.getUint16(offset, true)
    const length = v.getUint16(offset + 2, true)
    if (type === 3) {
      entries.push({
        number: v.getUint16(offset + 6, true),
        scrollType: v.getUint16(offset + 8, true),
        increment: fp3232(v, offset + 16),
      })
    }
    offset += length * 4
  }
  return entries
}

await test('XI2 Motion reports scroll valuators 2 and 3 matching the Scroll increments', () => {
  const { state, client } = open_client()
  const major = major_of(state, client)
  client.out.length = 0
  const device = attach_evdev(state, mouse())
  const query = send(state, client, request(major, XINPUT.XIQueryDevice, [...u16(device.id), 0, 0])).bytes
  const classes = scroll_classes(query)
  assert.deepEqual(classes.map((entry) => [entry.number, entry.scrollType]), [[2, 1], [3, 2]])
  send(
    state,
    client,
    request(major, XINPUT.XISelectEvents, [
      ...u32(state.screen.root),
      ...u16(1),
      ...u16(0),
      ...u16(ALL_DEVICES),
      ...u16(1),
      ...u32(1 << XINPUT_EVENT.Motion),
    ]),
  )
  client.out.length = 0

  scroll(state, 120, 360, { deviceid: 2, sourceid: device.id, master: true })
  const motion = client.out.find((bytes) => bytes[0] === 35 && view(bytes).getUint16(8, true) === XINPUT_EVENT.Motion)
  assert.ok(motion !== undefined, 'the client sees an XI2 Motion')
  const m = view(motion)
  assert.equal(m.getUint32(84, true), (1 << 2) | (1 << 3), 'the valuator mask names scroll valuators 2 and 3')
  assert.equal(m.getInt32(88, true), 360, 'valuator 2 carries the accumulated vertical scroll position')
  assert.equal(m.getInt32(96, true), 120, 'valuator 3 carries the accumulated horizontal scroll position')
  const vertical = classes.find((entry) => entry.number === 2)
  const horizontal = classes.find((entry) => entry.number === 3)
  assert.ok(Math.abs(360 / vertical.increment - 3) < 1e-6, 'the vertical delta matches three scroll units')
  assert.ok(Math.abs(120 / horizontal.increment - 1) < 1e-6, 'the horizontal delta matches one scroll unit')
  client.out.length = 0
  scroll(state, 0, 360, { deviceid: 2, sourceid: device.id, master: true })
  const second = view(
    client.out.find((bytes) => bytes[0] === 35 && view(bytes).getUint16(8, true) === XINPUT_EVENT.Motion),
  )
  assert.equal(second.getUint32(84, true), 1 << 2, 'only the changed axis is in the valuator mask')
  assert.equal(second.getInt32(88, true), 720, 'the next event carries the new absolute scroll position')
})
