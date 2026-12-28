// xinput-devices — real XI2 device classes, unknown ids and device properties.

import { assert, test } from 'test:runner'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { XINPUT, XINPUT_ERROR, XINPUT_EVENT } from 'rt:x11/server/protocol/xinput.js'
import { create_device } from '../src/backend/evdev_events.js'
import { attach_evdev } from '../src/server/devices.js'
import { receive } from '../src/server/connection.js'
import { open_client, request, send, u16, u32 } from './wire.js'

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const fp3232 = (v, offset) => v.getInt32(offset, true) + v.getUint32(offset + 4, true) / 0x100000000

const major_of = (state, client) =>
  send(state, client, request(CORE.QueryExtension, 0, named_body('XInputExtension'))).bytes[9]

const named_body = (name) => {
  const bytes = [...new TextEncoder().encode(name)]
  return [...u16(bytes.length), ...u16(0), ...bytes]
}

const parse_device = (reply) => {
  const v = view(reply)
  const count = v.getUint16(8, true)
  const id = v.getUint16(32, true)
  const use = v.getUint16(34, true)
  const attachment = v.getUint16(36, true)
  const numClasses = v.getUint16(38, true)
  const nameLength = v.getUint16(40, true)
  const enabled = reply[42] !== 0
  const name = new TextDecoder().decode(reply.subarray(44, 44 + nameLength))
  let offset = (44 + nameLength + 3) & ~3
  const classes = []
  for (let index = 0; index < numClasses; index++) {
    const type = v.getUint16(offset, true)
    const length = v.getUint16(offset + 2, true)
    const sourceid = v.getUint16(offset + 4, true)
    const entry = { type, length, sourceid }
    if (type === 0) {
      const countKeys = v.getUint16(offset + 6, true)
      entry.keys = []
      for (let i = 0; i < countKeys; i++) entry.keys.push(v.getUint32(offset + 8 + i * 4, true))
    } else if (type === 1) {
      entry.buttons = v.getUint16(offset + 6, true)
    } else if (type === 2) {
      entry.number = v.getUint16(offset + 6, true)
      entry.min = fp3232(v, offset + 12)
      entry.max = fp3232(v, offset + 20)
      entry.mode = reply[offset + 40]
    } else if (type === 3) {
      entry.number = v.getUint16(offset + 6, true)
      entry.scrollType = v.getUint16(offset + 8, true)
      entry.flags = v.getUint32(offset + 12, true)
      entry.increment = fp3232(v, offset + 16)
    } else if (type === 8) {
      entry.mode = reply[offset + 6]
      entry.touches = reply[offset + 7]
    } else if (type === 9) {
      entry.touches = reply[offset + 6]
    }
    classes.push(entry)
    offset += length * 4
  }
  return { count, id, use, attachment, enabled, name, classes }
}

const query_device = (state, client, major, id) => {
  const reply = send(state, client, request(major, XINPUT.XIQueryDevice, [...u16(id), 0, 0])).bytes
  return reply[0] === 1 ? parse_device(reply) : reply
}

const info = (minimum, maximum, value = minimum) => ({ minimum, maximum, value })

const attach = (state, fields) => {
  const evdev = create_device({ width: 1280, height: 800, ...fields })
  return attach_evdev(state, evdev)
}

const scene = () => {
  const { state, client } = open_client()
  return { state, client, major: major_of(state, client) }
}

await test('XIQueryDevice exposes a mouse with real buttons, relative valuators and scroll classes', () => {
  const { state, client, major } = scene()
  const mouse = attach(state, {
    name: 'USB Mouse',
    path: '/dev/input/event9',
    phys: 'usb-1',
    caps: {
      pointer: true,
      buttons: 2,
      left: true,
      relative: true,
      wheel: true,
      hwheel: true,
      wheelHiRes: true,
      hwheelHiRes: true,
      buttonCount: 7,
    },
  })
  const parsed = query_device(state, client, major, mouse.id)
  assert.deepEqual([parsed.count, parsed.id, parsed.use, parsed.attachment, parsed.name, parsed.enabled], [
    1,
    6,
    3,
    2,
    'USB Mouse',
    true,
  ])
  const button = parsed.classes.find((entry) => entry.type === 1)
  assert.equal(button.buttons, 7, 'the real button count is advertised')
  const valuators = parsed.classes.filter((entry) => entry.type === 2)
  assert.deepEqual(valuators.map((entry) => entry.number), [0, 1, 2, 3], 'x, y and the two scroll valuators')
  assert.ok(valuators.every((entry) => entry.sourceid === 6), 'class sourceid names the slave')
  assert.deepEqual(valuators.slice(0, 2).map((entry) => entry.mode), [0, 0], 'relative x/y axes')
  const scrolls = parsed.classes.filter((entry) => entry.type === 3)
  assert.deepEqual(scrolls.map((entry) => [entry.number, entry.scrollType]), [[2, 1], [3, 2]])
  assert.ok(scrolls.every((entry) => entry.flags === 2), 'preferred scroll direction')
  assert.ok(scrolls.every((entry) => Math.abs(entry.increment - 120) < 1e-6), 'one wheel detent is 120 hi-res units')
})

await test('XIQueryDevice exposes a keyboard with its real keycode set', () => {
  const { state, client, major } = scene()
  const keyboard = attach(state, {
    name: 'USB Keyboard',
    path: '/dev/input/event8',
    keyCodes: [38, 39, 56],
    caps: { keyboard: true },
  })
  const parsed = query_device(state, client, major, keyboard.id)
  assert.deepEqual([parsed.use, parsed.attachment], [4, 3], 'keyboard slave attached to the core keyboard master')
  assert.equal(parsed.classes.length, 1, 'a keyboard carries one key class')
  assert.deepEqual(parsed.classes[0].keys, [38, 39, 56], 'the keycodes came from the device capabilities')
})

await test('a keyboard interface with stray REL bits gets no Scroll class', () => {
  const { state, client, major } = scene()
  const keyboard = attach(state, {
    name: 'Keyboard Consumer Control',
    path: '/dev/input/event5',
    keyCodes: [38, 39],
    caps: { keyboard: true, hwheel: true, hwheelHiRes: true },
  })
  const parsed = query_device(state, client, major, keyboard.id)
  assert.equal(parsed.classes.length, 1, 'only the key class is advertised')
  assert.equal(parsed.classes[0].type, 0, 'the class is Key')
})

await test('a touchpad advertises absolute valuators, touch, gesture and raw-unit scroll increments', () => {
  const { state, client, major } = scene()
  const pad = attach(state, {
    name: 'Touchpad',
    path: '/dev/input/event7',
    abs: {
      x: info(0, 1481, 694),
      y: info(0, 911, 467),
      xCode: 0x35,
      yCode: 0x36,
      mt: true,
      tracking: true,
    },
    caps: { pointer: true, touch: true, left: true, buttonCount: 3 },
  })
  const parsed = query_device(state, client, major, pad.id)
  const valuators = parsed.classes.filter((entry) => entry.type === 2)
  assert.deepEqual(valuators.slice(0, 2).map((entry) => [entry.number, entry.min, entry.max, entry.mode]), [[
    0,
    0,
    1481,
    1,
  ], [1, 0, 911, 1]], 'absolute ranges come from the ABS axes')
  const scrolls = parsed.classes.filter((entry) => entry.type === 3)
  assert.ok(scrolls.every((entry) => Math.abs(entry.increment - 80) < 1e-6), 'touchpad scroll is in raw units')
  const touch = parsed.classes.find((entry) => entry.type === 8)
  assert.deepEqual([touch.mode, touch.touches], [2, 10], 'dependent touch with a touch limit')
  assert.equal(parsed.classes.find((entry) => entry.type === 9).touches, 4, 'gesture class supports four fingers')
})

await test('an unknown concrete device id is BadDevice, not an empty device list', () => {
  const { state, client, major } = scene()
  const reply = query_device(state, client, major, 99)
  const first = state.byName.get('XInputExtension').firstError
  assert.equal(reply[0], 0, 'an Error packet')
  assert.equal(reply[1], first + XINPUT_ERROR.BadDevice, 'BadDevice')
})

await test('Device Enabled is seeded, changeable and emits a property event', () => {
  const { state, client, major } = scene()
  const mouse = attach(state, {
    name: 'USB Mouse',
    path: '/dev/input/event9',
    phys: 'usb-1',
    caps: { pointer: true, left: true, relative: true, buttonCount: 5 },
  })
  const property = state.atoms.intern('Device Enabled')
  const type = state.atoms.intern('INTEGER')
  const selected = request(major, XINPUT.XISelectEvents, [
    ...u32(state.screen.root),
    ...u16(1),
    ...u16(0),
    ...u16(0),
    ...u16(1),
    ...u32(1 << 12),
  ])
  send(state, client, selected)
  client.out.length = 0

  const change = request(major, XINPUT.XIChangeProperty, [
    ...u16(mouse.id),
    0,
    8,
    ...u32(property),
    ...u32(type),
    ...u32(1),
    0,
    0,
    0,
    0,
  ])
  receive(state, client, change)
  assert.equal(mouse.enabled, false, 'writing zero disables the device')
  const event = client.out.find((bytes) =>
    bytes[0] === 35 && view(bytes).getUint16(8, true) === XINPUT_EVENT.PropertyEvent
  )
  assert.ok(event !== undefined, 'a PropertyEvent was delivered')
  assert.equal(view(event).getUint16(10, true), mouse.id, 'the property event names the device')
  assert.equal(view(event).getUint32(16, true), property, 'the property atom')
  assert.equal(event[20], 2, 'what is Modified')
  client.out.length = 0
  const parsed = query_device(state, client, major, mouse.id)
  assert.equal(parsed.enabled, false, 'XIQueryDevice reports the disabled state')
})
