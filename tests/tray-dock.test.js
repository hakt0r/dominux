// dock — the pure XEmbed state machine: docking, slot layout, message counts,
// event classification and shutdown. No X connection is opened here.

import { assert, test } from 'test:runner'
import { apply_event, create_dock, create_dock_model, OPCODE, tray_request } from '../src/tray/dock.js'
import { EVENT, FOCUS, focus_next, request_focus, XEMBED } from '../src/tray/xembed.js'
import { client_message, EVENT_MASK, parse_event } from 'rt:x11/wire.js'
import {
  atoms,
  DOCK_WINDOW,
  fake_dock,
  notify,
  opcode_event,
  tray_opcode_event,
  xembed_to_dock,
} from './tray-dock-helpers.js'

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

test('create_dock owns the selection, broadcasts MANAGER and adopts a missing _XEMBED_INFO icon', async () => {
  const { dock, state } = await fake_dock()
  const created = state.createWindows.find((entry) => entry.window === dock.window)
  assert.equal(created.visual, 0x21)
  assert.equal(created.background, 0x112233)
  const selectionAtom = dock.atoms['_NET_SYSTEM_TRAY_S0']
  assert.equal(dock.enabled, true)
  assert.equal(dock.window, 0x403)
  assert.equal(dock.selection_owned(), true)
  assert.equal(state.owners.get(selectionAtom), dock.window)
  const manager = state.events.find((entry) => entry.message_type === dock.atoms.MANAGER)
  assert.equal(manager.destination, 0x100)
  assert.equal(manager.event_mask, EVENT_MASK.STRUCTURE_NOTIFY)
  assert.deepEqual(manager.data, [0, selectionAtom, dock.window, 0, 0])
  const orientation = state.propertyWrites.find((entry) => entry.property === dock.atoms._NET_SYSTEM_TRAY_ORIENTATION)
  assert.deepEqual(orientation.values, [0])
  const visual = state.propertyWrites.find((entry) => entry.property === dock.atoms._NET_SYSTEM_TRAY_VISUAL)
  assert.deepEqual(visual.values, [0x21])
  const icon = 0x200001
  const effect = await dock.handle(tray_opcode_event(dock, OPCODE.REQUEST_DOCK, icon))
  assert.deepEqual(effect, { type: 'dock', window: icon, slot: { x: 0, width: 24 } })
  assert.deepEqual(state.reparents.find((entry) => entry.window === icon), {
    window: icon,
    parent: dock.window,
    x: 0,
    y: 0,
  })
  assert.deepEqual(state.configure.get(icon), { x: 0, y: 0, width: 24, height: 24, border_width: 0 })
  assert.equal(state.eventMasks.get(icon), EVENT_MASK.STRUCTURE_NOTIFY | (1 << 22))
  assert.ok(state.maps.includes(icon))
  assert.ok(state.propertyWrites.every((entry) => entry.window !== icon), 'the embedder never writes _XEMBED_INFO')
  const notify = state.events.find((entry) => entry.destination === icon && entry.message_type === dock.atoms._XEMBED)
  assert.deepEqual(notify.data, [0, XEMBED.EMBEDDED_NOTIFY, 0, dock.window, 0])
  assert.equal(notify.event_mask, 0)
  assert.equal(await dock.handle(tray_opcode_event(dock, OPCODE.REQUEST_DOCK, icon)), null)
  assert.equal(await dock.handle(tray_opcode_event(dock, OPCODE.REQUEST_DOCK, dock.window)), null)
  assert.equal(await dock.handle(tray_opcode_event(dock, OPCODE.REQUEST_DOCK, 0)), null)
})

test('the dock reads the _XEMBED_INFO MAPPED flag and follows property changes', async () => {
  const { dock, state } = await fake_dock()
  const icon = 0x200002
  state.properties.set(`${icon}:${dock.atoms._XEMBED_INFO}`, [1, 0])
  await dock.handle(tray_opcode_event(dock, OPCODE.REQUEST_DOCK, icon))
  assert.equal(dock.model.icon_info(icon).version, 1)
  assert.equal(dock.model.icon_info(icon).mapped, false)
  assert.ok(state.unmaps.includes(icon))
  assert.ok(!state.maps.includes(icon))
  assert.ok(state.propertyWrites.every((entry) => entry.window !== icon))
  const before = state.unmaps.filter((entry) => entry === icon).length
  state.properties.set(`${icon}:${dock.atoms._XEMBED_INFO}`, [1, 1])
  assert.equal(await dock.handle({ type: EVENT.PROPERTY_NOTIFY }), null)
  assert.equal(dock.model.icon_info(icon).mapped, true)
  assert.ok(state.maps.includes(icon))
  state.properties.set(`${icon}:${dock.atoms._XEMBED_INFO}`, [1, 0])
  await dock.handle({ type: EVENT.PROPERTY_NOTIFY })
  assert.ok(state.unmaps.filter((entry) => entry === icon).length > before)
  state.properties.delete(`${icon}:${dock.atoms._XEMBED_INFO}`)
  await dock.handle({ type: EVENT.PROPERTY_NOTIFY })
  assert.equal(dock.model.icon_info(icon).present, false)
  assert.equal(dock.model.icon_info(icon).mapped, true)
  assert.ok(state.maps.filter((entry) => entry === icon).length >= 2)
})

test('dock focus routing sets input focus and emits XEmbed focus and activation messages', async () => {
  const { dock, state } = await fake_dock()
  const first = 0x200003
  const second = 0x200004
  await dock.handle(tray_opcode_event(dock, OPCODE.REQUEST_DOCK, first))
  await dock.handle(tray_opcode_event(dock, OPCODE.REQUEST_DOCK, second))
  state.events.length = 0
  await dock.set_active(true)
  for (const icon of [first, second]) {
    assert.ok(state.events.some((entry) =>
      entry.destination === icon && entry.message_type === dock.atoms._XEMBED &&
      entry.data[1] === XEMBED.WINDOW_ACTIVATE
    ))
  }
  state.events.length = 0
  const requested = await dock.handle(xembed_to_dock(dock, request_focus({ timestamp: 7 })))
  assert.equal(requested.type, 'request_focus')
  assert.equal(requested.window, first)
  assert.deepEqual(state.focus, { revert_to: 2, focus: first, time: 7 })
  assert.ok(state.events.some((entry) =>
    entry.destination === first && entry.message_type === dock.atoms._XEMBED &&
    entry.data[1] === XEMBED.FOCUS_IN && entry.data[2] === FOCUS.CURRENT
  ))
  state.events.length = 0
  const next = await dock.handle(xembed_to_dock(dock, focus_next({ timestamp: 8 })))
  assert.equal(next.type, 'focus_in')
  assert.equal(next.window, second)
  assert.equal(next.detail, FOCUS.FIRST)
  assert.equal(state.focus.focus, second)
  assert.ok(
    state.events.some((entry) =>
      entry.destination === first && entry.message_type === dock.atoms._XEMBED && entry.data[1] === XEMBED.FOCUS_OUT
    ),
  )
  assert.ok(state.events.some((entry) =>
    entry.destination === second && entry.message_type === dock.atoms._XEMBED &&
    entry.data[1] === XEMBED.FOCUS_IN && entry.data[2] === FOCUS.FIRST
  ))
  state.events.length = 0
  await dock.set_active(false)
  assert.ok(state.events.some((entry) =>
    entry.destination === second && entry.message_type === dock.atoms._XEMBED &&
    entry.data[1] === XEMBED.WINDOW_DEACTIVATE
  ))
  assert.ok(
    state.events.some((entry) =>
      entry.destination === second && entry.message_type === dock.atoms._XEMBED && entry.data[1] === XEMBED.FOCUS_OUT
    ),
  )
})
