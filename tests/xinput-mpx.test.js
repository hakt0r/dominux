// xinput-mpx — device-aware XI2 pointer, focus, cursor, client-pointer and
// active grab behaviour across two live master pairs.

import { assert, test } from 'test:runner'
import { CORE, ERROR } from 'rt:x11/server/protocol/opcodes.js'
import { XINPUT, XINPUT_ERROR, XINPUT_EVENT, XINPUT_HIERARCHY } from 'rt:x11/server/protocol/xinput.js'
import { button, key } from '../src/server/input.js'
import { active_keyboard } from 'rt:x11/server/grabs.js'
import { create_client, receive } from '../src/server/connection.js'
import { open_client, request, send, setup_request, u16, u32 } from './wire.js'

const SLOT = 65536
const ALL_MASTER = 1
const KEY_PRESS = 1 << 2
const KEY_RELEASE = 1 << 3
const BUTTON_PRESS = 1 << 4

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const named_body = (name) => {
  const bytes = [...new TextEncoder().encode(name)]
  return [...u16(bytes.length), ...u16(0), ...bytes]
}
const major_of = (state, client) =>
  send(state, client, request(CORE.QueryExtension, 0, named_body('XInputExtension'))).bytes[9]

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

const hierarchy = (changes) => [...u16(changes.length), 0, 0, ...changes.flat()]
const add_master = (state, client, major, name) =>
  send(state, client, request(major, XINPUT.XIChangeHierarchy, hierarchy([add_master_body(name)])))

const attach_slave = (id, master) => [...u16(XINPUT_HIERARCHY.AttachSlave), ...u16(2), ...u16(id), ...u16(master)]
const detach_slave = (id) => [...u16(XINPUT_HIERARCHY.DetachSlave), ...u16(2), ...u16(id), 0, 0]

const scene = () => {
  const { state, client } = open_client()
  const major = major_of(state, client)
  add_master(state, client, major, 'seat B')
  return { state, client, major }
}

const xi_events = (client, type) => {
  const events = client.out.filter((bytes) => bytes[0] === 35 && view(bytes).getUint16(8, true) === type)
  client.out.length = 0
  return events
}

await test('AddMaster creates a live master pair with its own pointer, keyboard, cursor and grabs', () => {
  const { state, major, client } = scene()
  assert.equal(state.input.masters.size, 2, 'two live master pairs')
  const second = state.input.masters.get(6)
  assert.equal(second.keyboardId, 7)
  assert.equal(second.name, 'seat B')
  assert.notEqual(second.pointer, state.input.pointer, 'pointer state is isolated')
  assert.notEqual(second.keyboard, state.input.keyboard, 'keyboard state is isolated')
  assert.notEqual(second.grabs, state.input.grabs, 'active grabs are isolated')
  assert.ok(second.cursor.image !== undefined, 'the new master has cursor state')
  const reply = send(state, client, request(major, XINPUT.XIQueryDevice, [...u16(6), 0, 0])).bytes
  assert.equal(view(reply).getUint16(36, true), 7, 'the pointer master is paired with keyboard 7')
})

await test('XIGetClientPointer uses the XI2 reply layout and preserves set', () => {
  const { state, client, major } = scene()
  const before = send(state, client, request(major, XINPUT.XIGetClientPointer, u32(state.screen.root))).bytes
  assert.equal(before.length, 32)
  assert.equal(before[0], 1)
  assert.equal(before[1], XINPUT.XIGetClientPointer)
  assert.equal(before[8], 0, 'set is clear by default')
  assert.equal(before[9], 0, 'padding byte')
  assert.equal(view(before).getUint16(10, true), 2, 'unset replies the core pointer')

  const response = send(
    state,
    client,
    request(major, XINPUT.XISetClientPointer, [...u32(state.screen.root), ...u16(6), ...u16(0)]),
  )
  assert.equal(response, null, 'XISetClientPointer is silent')
  const after = send(state, client, request(major, XINPUT.XIGetClientPointer, u32(state.screen.root))).bytes
  assert.equal(after[8], 1, 'set is reported')
  assert.equal(after[9], 0)
  assert.equal(view(after).getUint16(10, true), 6, 'deviceid is the client pointer')
})

await test('XISetClientPointer rejects a slave or non-pointer device', () => {
  const { state, client, major } = scene()
  const firstError = state.byName.get('XInputExtension').firstError
  state.input.devices.push({ id: 8, name: 'mouse', use: 'slave', type: 'pointer', attachment: 6, enabled: true })
  const slave =
    send(state, client, request(major, XINPUT.XISetClientPointer, [...u32(state.screen.root), ...u16(8), ...u16(0)]))
      .bytes
  assert.equal(slave[0], 0)
  assert.equal(slave[1], firstError + XINPUT_ERROR.BadDevice)
  const keyboard =
    send(state, client, request(major, XINPUT.XISetClientPointer, [...u32(state.screen.root), ...u16(7), ...u16(0)]))
      .bytes
  assert.equal(keyboard[0], 0)
  assert.equal(keyboard[1], firstError + XINPUT_ERROR.BadDevice)
})

await test('core pointer requests follow the ClientPointer', () => {
  const { state, client, major } = scene()
  const second = state.input.masters.get(6)
  second.pointer.x = 44
  second.pointer.y = 45
  send(state, client, request(major, XINPUT.XISetClientPointer, [...u32(state.screen.root), ...u16(6), ...u16(0)]))

  const query = send(state, client, request(CORE.QueryPointer, 0, u32(state.screen.root))).bytes
  assert.equal(view(query).getInt16(16, true), 44, 'QueryPointer reads the client pointer x')
  assert.equal(view(query).getInt16(18, true), 45, 'QueryPointer reads the client pointer y')

  send(
    state,
    client,
    request(CORE.WarpPointer, 0, [
      ...u32(0),
      ...u32(state.screen.root),
      ...u16(0),
      ...u16(0),
      ...u16(0),
      ...u16(0),
      ...u16(30),
      ...u16(31),
    ]),
  )
  assert.equal(second.pointer.x, 30, 'core WarpPointer moves the ClientPointer')
  assert.equal(second.pointer.y, 31)
  assert.notEqual(state.input.pointer.x, 30, 'the core pointer is untouched')

  const grab = send(
    state,
    client,
    request(CORE.GrabPointer, 0, [
      ...u32(state.screen.root),
      ...u16(0),
      1,
      1,
      ...u32(0),
      ...u32(0),
      ...u32(0),
    ]),
  ).bytes
  assert.equal(grab[1], 0, 'the core grab succeeds on the ClientPointer master')
  assert.equal(second.grabs.pointer.client, client)
  assert.equal(state.input.grabs.pointer, null, 'the core master has no grab')
})

await test('XIQueryPointer honours deviceid and resolves an attached slave to its master', () => {
  const { state, client, major } = scene()
  const second = state.input.masters.get(6)
  second.pointer.x = 70
  second.pointer.y = 80
  second.pointer.buttons = 1 << 1
  const root = state.screen.root

  const direct = send(state, client, request(major, XINPUT.XIQueryPointer, [...u32(root), ...u16(6), ...u16(0)])).bytes
  assert.equal(direct[0], 1)
  assert.equal(view(direct).getInt32(16, true), 70 * SLOT, 'root x comes from the selected master')
  assert.equal(view(direct).getInt32(20, true), 80 * SLOT, 'root y comes from the selected master')
  assert.equal(view(direct).getUint32(56, true), 1 << 1, 'button state comes from that master')

  state.input.devices.push({ id: 8, name: 'seat B mouse', use: 'slave', type: 'pointer', attachment: 6, enabled: true })
  const viaSlave =
    send(state, client, request(major, XINPUT.XIQueryPointer, [...u32(root), ...u16(8), ...u16(0)])).bytes
  assert.equal(viaSlave[0], 1)
  assert.equal(view(viaSlave).getInt32(16, true), 70 * SLOT, 'a slave resolves to its attached master')

  send(state, client, request(major, XINPUT.XIChangeHierarchy, hierarchy([detach_slave(8)])))
  const firstError = state.byName.get('XInputExtension').firstError
  const floating =
    send(state, client, request(major, XINPUT.XIQueryPointer, [...u32(root), ...u16(8), ...u16(0)])).bytes
  assert.equal(floating[0], 0)
  assert.equal(floating[1], firstError + XINPUT_ERROR.BadDevice, 'a floating slave is BadDevice')
})

await test('XIWarpPointer moves only the named master and rejects floating devices', () => {
  const { state, client, major } = scene()
  const second = state.input.masters.get(6)
  const core = { x: state.input.pointer.x, y: state.input.pointer.y }
  const fp = (value) => u32(Math.round(value * SLOT))
  const body = (deviceid) => [
    ...u32(0),
    ...u32(state.screen.root),
    ...fp(0),
    ...fp(0),
    ...u16(0),
    ...u16(0),
    ...fp(123),
    ...fp(234),
    ...u16(deviceid),
    ...u16(0),
  ]
  send(state, client, request(major, XINPUT.XIWarpPointer, body(6)))
  assert.equal(second.pointer.x, 123, 'the second pointer warped')
  assert.equal(second.pointer.y, 234)
  assert.deepEqual([state.input.pointer.x, state.input.pointer.y], [core.x, core.y], 'the core pointer did not move')

  state.input.devices.push({ id: 8, name: 'floating', use: 'slave', type: 'pointer', attachment: 0, enabled: true })
  const firstError = state.byName.get('XInputExtension').firstError
  const rejected = send(state, client, request(major, XINPUT.XIWarpPointer, body(8))).bytes
  assert.equal(rejected[0], 0)
  assert.equal(rejected[1], firstError + XINPUT_ERROR.BadDevice)
  assert.equal(second.pointer.x, 123, 'a rejected warp leaves the master unchanged')
})

await test('XIChangeCursor applies a cursor to the named master only', () => {
  const { state, client, major } = scene()
  const second = state.input.masters.get(6)
  const cursorId = 0x770001
  state.resources.set(cursorId, { type: 'cursor', id: cursorId, owner: client.id, kind: 'glyph', sourceChar: 34 })
  const before = state.cursor
  const response = send(
    state,
    client,
    request(major, XINPUT.XIChangeCursor, [...u32(state.screen.root), ...u32(cursorId), ...u16(6), ...u16(0)]),
  )
  assert.equal(response, null)
  assert.equal(second.cursor.xi.cursor, cursorId, 'the request is recorded on the master cursor')
  assert.equal(second.cursor.resourceId, cursorId)
  assert.equal(second.cursor.image.name, 'crosshair', 'the cursor image changed on the second master')
  assert.equal(state.cursor, before, 'the core cursor is untouched')
  assert.equal(state.xiCursor, undefined, 'the core xiCursor alias is untouched')
})

await test('XISetFocus and XIGetFocus target the named master keyboard', () => {
  const { state, client, major } = scene()
  const second = state.input.masters.get(6)
  const root = state.screen.root
  const response = send(
    state,
    client,
    request(major, XINPUT.XISetFocus, [...u32(root), ...u32(0), ...u16(7), ...u16(0)]),
  )
  assert.equal(response, null)
  assert.equal(second.keyboard.focus, root, 'the second keyboard focus moved')
  assert.equal(state.input.keyboard.focus, 1, 'the core keyboard focus is unchanged')

  const sub = send(state, client, request(major, XINPUT.XIGetFocus, [...u16(7), ...u16(0)])).bytes
  assert.equal(sub.length, 32)
  assert.equal(view(sub).getUint32(8, true), root, 'XIGetFocus reads the second keyboard focus')
  const core = send(state, client, request(major, XINPUT.XIGetFocus, [...u16(3), ...u16(0)])).bytes
  assert.equal(view(core).getUint32(8, true), 1, 'the core keyboard focus stays PointerRoot')
})

await test('active XI2 grabs are isolated per master and freeze that master only', () => {
  const { state, client, major } = scene()
  const other = create_client(state, 0, 'other')
  receive(state, other, setup_request())
  other.out.length = 0
  const second = state.input.masters.get(6)
  const grab = (deviceid, mask = [KEY_PRESS, KEY_RELEASE]) => [
    ...u32(state.screen.root),
    ...u32(0),
    ...u32(0),
    ...u16(deviceid),
    0,
    1,
    0,
    0,
    ...u16(mask.length),
    ...mask.flatMap(u32),
  ]
  const first = send(state, client, request(major, XINPUT.XIGrabDevice, grab(6))).bytes
  assert.equal(first[8], 0, 'the second master grab succeeds')
  assert.equal(second.grabs.pointer.client, client)
  assert.equal(state.input.grabs.pointer, null, 'the core master has no grab')

  const core = send(state, other, request(major, XINPUT.XIGrabDevice, grab(2))).bytes
  assert.equal(core[8], 0, 'grabbing the core pointer does not collide with the second master')
  assert.equal(state.input.grabs.pointer.client, other)

  const contested = send(state, other, request(major, XINPUT.XIGrabDevice, grab(6))).bytes
  assert.equal(contested[8], 1, 'a second client on the same master gets AlreadyGrabbed')

  const coreKeyboard = send(state, other, request(major, XINPUT.XIGrabDevice, grab(3))).bytes
  assert.equal(coreKeyboard[8], 0, 'the core keyboard grab succeeds too')
  send(state, client, request(major, XINPUT.XIGrabDevice, grab(7)))
  const secondFrozen = send(state, client, request(major, XINPUT.XIGrabDevice, grab(7))).bytes
  assert.equal(second.grabs.keyboardFrozen, true, 'the second keyboard is frozen by its Sync grab')
  assert.equal(secondFrozen[8], 0, 'the owner can re-grab its master')
  assert.equal(state.input.grabs.keyboardFrozen, true, 'the core keyboard keeps its own Sync freeze')

  assert.deepEqual(
    second.grabs.keyboard.xiMask,
    [KEY_PRESS, KEY_RELEASE],
    `mask ${JSON.stringify(second.grabs.keyboard.xiMask)}`,
  )
  assert.equal(state.resources.has(second.grabs.keyboard.window), true, 'grab window resolves')
  assert.equal(second.grabs.keyboard.client, client, 'grab owner is this client')
  client.out.length = 0
  other.out.length = 0
  key(state, 40, true, null, second)
  assert.equal(second.grabs.keyboardPending.length, 1, 'the second master queues its key')
  assert.equal(state.input.grabs.keyboardPending.length, 0, 'the core queue stays empty')
  key(state, 41, true)
  assert.equal(state.input.grabs.keyboardPending.length, 1, 'the core master queues independently')

  receive(state, client, request(major, XINPUT.XIAllowEvents, [...u32(0), ...u16(7), 1, 0]))
  assert.equal(second.grabs.keyboardFrozen, false, 'XIAllowEvents thaws the second master')
  assert.equal(state.input.grabs.keyboardFrozen, true, 'the core master stays frozen')
  assert.equal(second.grabs.keyboardPending.length, 0, 'the second queue flushed')
  assert.ok(active_keyboard(state, second) !== null, 'the grab survives the flush')
  const press = xi_events(client, XINPUT_EVENT.KeyPress)
  assert.equal(press.length, 1, 'the queued second key reached the grab owner')
  assert.equal(view(press[0]).getUint16(10, true), 7, 'the grab event names the second keyboard')
})

await test('a passive grab on a second master matches only that master', () => {
  const { state, client, major } = scene()
  const passive = [
    ...u32(0),
    ...u32(state.screen.root),
    ...u32(0),
    ...u32(1),
    ...u16(6),
    ...u16(1),
    ...u16(1),
    0,
    1,
    1,
    1,
    0,
    0,
    ...u32(BUTTON_PRESS),
    ...u32(0x80000000),
  ]
  const reply = send(state, client, request(major, XINPUT.XIPassiveGrabDevice, passive)).bytes
  assert.equal(reply[0], 1)
  client.out.length = 0
  button(state, 1, true, { deviceid: 2, sourceid: 4, master: true })
  assert.equal(xi_events(client, XINPUT_EVENT.ButtonPress).length, 0, 'the core pointer does not match')
  button(state, 1, false, { deviceid: 2, sourceid: 4, master: true })
  client.out.length = 0
  const second = state.input.masters.get(6)
  button(state, 1, true, null, second)
  const events = xi_events(client, XINPUT_EVENT.ButtonPress)
  assert.equal(events.length, 1, 'the named master triggers the passive grab')
  assert.equal(view(events[0]).getUint16(10, true), 6, 'the event carries the second master id')
})
