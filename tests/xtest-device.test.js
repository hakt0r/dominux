// xtest-device — XTestFakeInput honours the trailing deviceid byte, routing
// synthetic input to the named master or through an attached slave.

import { assert, test } from 'test:runner'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { XINPUT, XINPUT_HIERARCHY } from 'rt:x11/server/protocol/xinput.js'
import { XTEST, XTEST_FAKE_INPUT } from 'rt:x11/server/protocol/xtest.js'
import { create_device } from '../src/backend/evdev_events.js'
import { attach_evdev } from '../src/server/devices.js'
import { receive } from '../src/server/connection.js'
import { open_client, request, send, u16, u32 } from './wire.js'

const named_body = (name) => {
  const bytes = [...new TextEncoder().encode(name)]
  return [...u16(bytes.length), ...u16(0), ...bytes]
}
const extension_major = (state, client, name) =>
  send(state, client, request(CORE.QueryExtension, 0, named_body(name))).bytes[9]

const hierarchy = (changes) => [...u16(changes.length), 0, 0, ...changes.flat()]
const add_master_body = (name) => {
  const bytes = [...new TextEncoder().encode(name)]
  const words = Math.ceil((8 + bytes.length) / 4)
  const padding = words * 4 - 8 - bytes.length
  return [
    ...u16(XINPUT_HIERARCHY.AddMaster),
    ...u16(words),
    ...u16(bytes.length),
    0,
    1,
    ...bytes,
    ...new Array(padding).fill(0),
  ]
}
const attach_slave = (id, master) => [...u16(XINPUT_HIERARCHY.AttachSlave), ...u16(2), ...u16(id), ...u16(master)]
const detach_slave = (id) => [...u16(XINPUT_HIERARCHY.DetachSlave), ...u16(2), ...u16(id), 0, 0]

const fake_body = ({ type, detail = 0, time = 0, root = 0, x = 0, y = 0, deviceid = 0 }) => [
  type,
  detail,
  0,
  0,
  ...u32(time),
  ...u32(root),
  ...u32(0),
  ...u32(0),
  ...u16(x & 0xffff),
  ...u16(y & 0xffff),
  ...u32(0),
  ...u16(0),
  0,
  deviceid,
]

const scene = () => {
  const { state, client } = open_client()
  const xi = extension_major(state, client, 'XInputExtension')
  const xtest = extension_major(state, client, 'XTEST')
  send(state, client, request(xi, XINPUT.XIChangeHierarchy, hierarchy([add_master_body('seat B')])))
  return { state, client, xi, xtest }
}

const fake = (state, client, xtest, fields) => {
  receive(state, client, request(xtest, XTEST.FakeInput, fake_body(fields)))
  client.out.length = 0
}

await test('XTest absolute and relative motion target the named master pointer', () => {
  const { state, client, xtest } = scene()
  const second = state.input.masters.get(6)
  const core = { x: state.input.pointer.x, y: state.input.pointer.y }
  fake(state, client, xtest, { type: XTEST_FAKE_INPUT.MotionNotify, x: 120, y: 90, deviceid: 6 })
  assert.equal(second.pointer.x, 120, 'the second pointer moved to root x')
  assert.equal(second.pointer.y, 90)
  assert.deepEqual([state.input.pointer.x, state.input.pointer.y], [core.x, core.y], 'the core pointer is untouched')

  fake(state, client, xtest, { type: XTEST_FAKE_INPUT.MotionNotify, detail: 1, x: 10, y: -5, deviceid: 6 })
  assert.equal(second.pointer.x, 130, 'relative motion is applied to the named master')
  assert.equal(second.pointer.y, 85)
})

await test('XTest buttons and keys route to the named master pair', () => {
  const { state, client, xtest } = scene()
  const second = state.input.masters.get(6)
  fake(state, client, xtest, {
    type: XTEST_FAKE_INPUT.ButtonPress,
    detail: 1,
    x: 50,
    y: 50,
    deviceid: 6,
  })
  assert.equal(second.pointer.buttons, 1 << 1, 'the second pointer holds button 1')
  assert.equal(state.input.pointer.buttons, 0, 'the core pointer button state is untouched')
  fake(state, client, xtest, {
    type: XTEST_FAKE_INPUT.ButtonRelease,
    detail: 1,
    x: 50,
    y: 50,
    deviceid: 6,
  })
  assert.equal(second.pointer.buttons, 0, 'the release clears the second pointer')

  fake(state, client, xtest, { type: XTEST_FAKE_INPUT.KeyPress, detail: 40, deviceid: 7 })
  assert.equal(second.keyboard.keysDown.has(40), true, 'the second keyboard saw the press')
  assert.equal(state.input.keysDown.has(40), false, 'the core keyboard did not')
  fake(state, client, xtest, { type: XTEST_FAKE_INPUT.KeyRelease, detail: 40, deviceid: 7 })
  assert.equal(second.keyboard.keysDown.has(40), false)
})

await test('XTest deviceid 0 keeps the core pair and a slave resolves to its master', () => {
  const { state, client, xi, xtest } = scene()
  const second = state.input.masters.get(6)
  fake(state, client, xtest, { type: XTEST_FAKE_INPUT.MotionNotify, x: 33, y: 44, deviceid: 0 })
  assert.equal(state.input.pointer.x, 33, 'default deviceid targets the core pointer')
  assert.equal(state.input.pointer.y, 44)
  fake(state, client, xtest, { type: XTEST_FAKE_INPUT.KeyPress, detail: 41, deviceid: 0 })
  assert.equal(state.input.keysDown.has(41), true, 'default deviceid targets the core keyboard')

  const evdev = create_device({
    name: 'seat B mouse',
    path: '/dev/input/event9',
    caps: { pointer: true, left: true, relative: true, buttonCount: 5 },
  })
  const slave = attach_evdev(state, evdev)
  receive(state, client, request(xi, XINPUT.XIChangeHierarchy, hierarchy([attach_slave(slave.id, 6)])))
  client.out.length = 0

  fake(state, client, xtest, { type: XTEST_FAKE_INPUT.MotionNotify, x: 77, y: 88, deviceid: slave.id })
  assert.equal(second.pointer.x, 77, 'a slave deviceid resolves to its attached master')
  assert.equal(second.pointer.y, 88)
  assert.equal(state.input.pointer.x, 33, 'the core pointer stays put')

  receive(state, client, request(xi, XINPUT.XIChangeHierarchy, hierarchy([detach_slave(slave.id)])))
  const x = second.pointer.x
  fake(state, client, xtest, { type: XTEST_FAKE_INPUT.MotionNotify, x: 200, y: 200, deviceid: slave.id })
  assert.equal(second.pointer.x, x, 'a floating slave injects nothing')
})
