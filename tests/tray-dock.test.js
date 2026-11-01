// dock — the pure XEmbed state machine: docking, slot layout, message counts,
// event classification and shutdown. No X connection is opened here.

import { test, assert } from 'test:runner'
import { apply_event, create_dock_model, OPCODE, tray_request } from '../src/tray/dock.js'
import { client_message, parse_event } from '../src/bar/x11/wire.js'

const OPCODE_ATOM = 0x1234
const DOCK_WINDOW = 0x55
const atoms = { _NET_SYSTEM_TRAY_OPCODE: OPCODE_ATOM }

const opcode_event = (opcode, window, format = 32) =>
  parse_event(client_message({ window: DOCK_WINDOW, type: OPCODE_ATOM, format, data: [0, opcode, window, 0, 0] }))

const notify = (type, window) => {
  const packet = new Uint8Array(32)
  packet[0] = type
  new DataView(packet.buffer).setUint32(8, window, true)
  return parse_event(packet)
}

test('docked icons keep insertion order and expose slots', () => {
  const model = create_dock_model({ width: 96, height: 24 })
  assert.deepEqual(model.slots(), [])
  assert.equal(model.dock_width(), 96)
  const first = model.dock(0x200001)
  const second = model.dock(0x200002)
  assert.deepEqual(first, { x: 0, width: 24 })
  assert.deepEqual(second, { x: 24, width: 24 })
  assert.deepEqual(model.icons(), [0x200001, 0x200002])
  assert.deepEqual(model.slots(), [{ x: 0, width: 24 }, { x: 24, width: 24 }])
  assert.equal(model.dock(0x200001), null, 'a duplicate dock is ignored')
  assert.deepEqual(model.icons(), [0x200001, 0x200002])
})

test('undock removes the icon and compacts the slots', () => {
  const model = create_dock_model({ width: 96, height: 24 })
  model.dock(0x1)
  model.dock(0x2)
  model.dock(0x3)
  assert.equal(model.undock(0x2), true)
  assert.deepEqual(model.icons(), [0x1, 0x3])
  assert.deepEqual(model.slots(), [{ x: 0, width: 24 }, { x: 24, width: 24 }])
  assert.equal(model.undock(0x2), false, 'a second unmap is harmless')
})

test('a zero-width dock disables docking', () => {
  const model = create_dock_model({ width: 0, height: 24 })
  assert.equal(model.dock(0x1), null)
  assert.deepEqual(model.slots(), [])
  assert.deepEqual(model.release(), [])
})

test('the tray opcode message parses only for the opcode atom', () => {
  const event = opcode_event(OPCODE.REQUEST_DOCK, 0x200001)
  assert.deepEqual(tray_request(event, atoms), { opcode: 0, window: 0x200001 })
  assert.equal(tray_request(event, { _NET_SYSTEM_TRAY_OPCODE: 0x999 }), null)
  assert.equal(tray_request(notify(18, 0x200001), atoms), null)
})

test('REQUEST_DOCK docks the window into the next slot', () => {
  const model = create_dock_model({ width: 96, height: 24 })
  const effect = apply_event(model, opcode_event(OPCODE.REQUEST_DOCK, 0x200001), atoms)
  assert.deepEqual(effect, { type: 'dock', window: 0x200001, slot: { x: 0, width: 24 } })
  assert.deepEqual(model.icons(), [0x200001])
})

test('BEGIN_MESSAGE and CANCEL_MESSAGE count defensively', () => {
  const model = create_dock_model({ width: 96, height: 24 })
  model.dock(0x1)
  const begin = apply_event(model, opcode_event(OPCODE.BEGIN_MESSAGE, 0x1), atoms)
  assert.equal(begin.count, 1)
  assert.equal(model.message_count(0x1), 1)
  apply_event(model, opcode_event(OPCODE.BEGIN_MESSAGE, 0x1), atoms)
  assert.equal(model.message_count(0x1), 2)
  const cancel = apply_event(model, opcode_event(OPCODE.CANCEL_MESSAGE, 0x1), atoms)
  assert.equal(cancel.count, 1)
  assert.equal(model.message_count(0x1), 1)
  apply_event(model, opcode_event(OPCODE.CANCEL_MESSAGE, 0x1), atoms)
  assert.equal(model.message_count(0x1), 0)
  const extra = apply_event(model, opcode_event(OPCODE.CANCEL_MESSAGE, 0x1), atoms)
  assert.equal(extra.count, 0, 'a cancel without a begin never goes negative')
  assert.deepEqual(model.icons(), [0x1], 'messages do not undock the icon')
})

test('UnmapNotify and DestroyNotify remove an icon', () => {
  const model = create_dock_model({ width: 96, height: 24 })
  model.dock(0x1)
  model.dock(0x2)
  assert.deepEqual(apply_event(model, notify(18, 0x1), atoms), { type: 'remove', window: 0x1 })
  assert.deepEqual(model.icons(), [0x2])
  assert.deepEqual(apply_event(model, notify(17, 0x2), atoms), { type: 'remove', window: 0x2 })
  assert.deepEqual(model.icons(), [])
  assert.equal(apply_event(model, notify(18, 0x2), atoms), null, 'an unknown window is ignored')
})

test('shutdown releases every icon once', () => {
  const model = create_dock_model({ width: 48, height: 24 })
  model.dock(0x1)
  model.dock(0x2)
  assert.deepEqual(model.release(), [0x1, 0x2])
  assert.equal(model.released, true)
  assert.deepEqual(model.icons(), [])
  assert.deepEqual(model.release(), [], 'a second release is a no-op')
  assert.equal(model.dock(0x3), null, 'a released dock accepts nothing')
})

test('an unrelated ClientMessage is ignored', () => {
  const model = create_dock_model({ width: 96, height: 24 })
  const event = parse_event(client_message({ window: DOCK_WINDOW, type: 0x999, data: [0, 0, 0x200001, 0, 0] }))
  assert.equal(apply_event(model, event, atoms), null)
  assert.deepEqual(model.icons(), [])
})
