// dock — the pure XEmbed state machine: docking, slot layout, message counts,
// event classification and shutdown. No X connection is opened here.

import { assert, test } from 'test:runner'
import { OPCODE } from '../src/tray/dock.js'
import {
  EVENT,
  grab_key,
  request_focus,
  tray_balloon_opcode,
  tray_message_data_chunks,
  ungrab_key,
  XEMBED,
  xembed_data,
} from '../src/tray/xembed.js'
import { client_message, parse_event } from 'rt:x11/wire.js'
import { atoms, data_to_dock, fake_dock, tray_opcode_event, xembed_to_dock } from './tray-dock-helpers.js'

test('dock reflow reconfigures survivors and unmaps overflow when the bar shrinks', async () => {
  const { dock, state } = await fake_dock({ width: 96, height: 24 })
  const icons = [0x200010, 0x200011, 0x200012]
  for (const icon of icons) await dock.handle(tray_opcode_event(dock, OPCODE.REQUEST_DOCK, icon))
  await dock.place({ x: 20, width: 48 })
  assert.equal(dock.dock_width(), 48)
  assert.equal(dock.width, 48)
  assert.equal(dock.model.overflow(), 1)
  assert.deepEqual(dock.model.overflow_icons(), [icons[2]])
  assert.deepEqual(state.configure.get(icons[0]), { x: 0, y: 0, width: 24, height: 24, border_width: 0 })
  assert.deepEqual(state.configure.get(icons[1]), { x: 24, y: 0, width: 24, height: 24, border_width: 0 })
  assert.ok(state.unmaps.includes(icons[2]))
  await dock.place({ x: 20, width: 96 })
  assert.equal(dock.model.overflow(), 0)
  assert.deepEqual(state.configure.get(icons[2]), { x: 48, y: 0, width: 24, height: 24, border_width: 0 })
  assert.ok(state.maps.filter((entry) => entry === icons[2]).length >= 2)
})

test('an ARGB tray visual is created with depth 32 and advertised', async () => {
  const { dock, state } = await fake_dock({ visual: 0x21, argb_visual: 0x23 })
  const created = state.createWindows.find((entry) => entry.window === dock.window)
  assert.equal(created.visual, 0x23)
  assert.equal(created.depth, 32)
  const visual = state.propertyWrites.find((entry) => entry.property === dock.atoms._NET_SYSTEM_TRAY_VISUAL)
  assert.deepEqual(visual.values, [0x23])
  assert.equal(dock.visual, 0x23)
  assert.equal(dock.depth, 32)
})

test('incoming key grabs use X11 grab requests and focus loss clears input focus', async () => {
  const { dock, state } = await fake_dock()
  const icon = 0x200050
  await dock.handle(tray_opcode_event(dock, OPCODE.REQUEST_DOCK, icon))
  await dock.handle(xembed_to_dock(dock, grab_key({ timestamp: 1, keycode: 38 })))
  assert.deepEqual(state.grabs, [{ keycode: 38, window: dock.window, modifiers: 0x8000 }])
  await dock.handle(xembed_to_dock(dock, ungrab_key({ timestamp: 2, keycode: 38 })))
  assert.deepEqual(state.ungrabs, [{ keycode: 38, window: dock.window, modifiers: 0x8000 }])
  await dock.set_active(true)
  await dock.handle(xembed_to_dock(dock, request_focus({ timestamp: 3 })))
  state.events.length = 0
  const effect = await dock.handle(xembed_to_dock(dock, xembed_data({ timestamp: 4, opcode: XEMBED.FOCUS_OUT })))
  assert.equal(effect.type, 'focus_out')
  assert.equal(state.focus.focus, dock.window)
  assert.ok(state.events.some((entry) => entry.destination === icon && entry.data[1] === XEMBED.FOCUS_OUT))
})

test('dock place can change height and a released dock can be reacquired', async () => {
  const { dock, state } = await fake_dock({ width: 96, height: 24 })
  const icon = 0x200060
  await dock.handle(tray_opcode_event(dock, OPCODE.REQUEST_DOCK, icon))
  await dock.place({ x: 10, y: 2, width: 48, height: 32 })
  assert.equal(dock.dock_height(), 32)
  assert.deepEqual(state.configure.get(dock.window), { x: 10, y: 2, width: 48, height: 32 })
  assert.equal(state.configure.get(icon).height, 32)
})

test('a second dock reacquires the selection after a clean release', async () => {
  const { channel, state, dock } = await fake_dock()
  const selectionAtom = dock.atoms['_NET_SYSTEM_TRAY_S0']
  await dock.release()
  assert.equal(state.owners.has(selectionAtom), false)
  const next = await fake_dock({ channel, state })
  assert.equal(next.dock.selection_owned(), true)
  assert.equal(state.owners.get(selectionAtom), next.dock.window)
  assert.equal(state.events.filter((entry) => entry.message_type === next.dock.atoms.MANAGER).length, 2)
})

test('SelectionClear releases icons and destroys the dock without clearing the new owner', async () => {
  const { dock, state } = await fake_dock()
  const selectionAtom = dock.atoms['_NET_SYSTEM_TRAY_S0']
  const icon = 0x200020
  await dock.handle(tray_opcode_event(dock, OPCODE.REQUEST_DOCK, icon))
  await dock.set_active(true)
  state.owners.set(selectionAtom, 0x999)
  state.events.length = 0
  state.reparents.length = 0
  state.maps.length = 0
  state.destroyed.length = 0
  state.setOwners.length = 0
  const effect = await dock.handle({ type: EVENT.SELECTION_CLEAR })
  assert.deepEqual(effect, { type: 'selection_clear', windows: [icon] })
  assert.equal(dock.selection_owned(), false)
  assert.equal(dock.model.released, true)
  assert.ok(state.reparents.some((entry) => entry.window === icon && entry.parent === 0x100))
  assert.ok(state.maps.includes(icon))
  assert.ok(state.destroyed.includes(dock.window))
  assert.equal(state.setOwners.length, 0, 'the displaced owner does not clear the selection')
  assert.equal(state.owners.get(selectionAtom), 0x999)
  assert.ok(state.events.some((entry) =>
    entry.destination === icon && entry.message_type === dock.atoms._XEMBED &&
    entry.data[1] === XEMBED.WINDOW_DEACTIVATE
  ))
  assert.equal(await dock.handle(tray_opcode_event(dock, OPCODE.REQUEST_DOCK, 0x200021)), null)
})

test('clean release deactivates icons, reparents them and clears the selection once', async () => {
  const { dock, state } = await fake_dock()
  const selectionAtom = dock.atoms['_NET_SYSTEM_TRAY_S0']
  const icon = 0x200030
  await dock.handle(tray_opcode_event(dock, OPCODE.REQUEST_DOCK, icon))
  state.events.length = 0
  state.reparents.length = 0
  state.setOwners.length = 0
  state.destroyed.length = 0
  await dock.release()
  assert.equal(dock.model.released, true)
  assert.equal(dock.selection_owned(), false)
  assert.ok(state.events.some((entry) =>
    entry.destination === icon && entry.message_type === dock.atoms._XEMBED &&
    entry.data[1] === XEMBED.WINDOW_DEACTIVATE
  ))
  assert.ok(state.reparents.some((entry) => entry.window === icon && entry.parent === 0x100))
  assert.equal(state.setOwners.at(-1).window, 0)
  assert.equal(state.owners.has(selectionAtom), false)
  assert.ok(state.destroyed.includes(dock.window))
  await dock.release()
  assert.equal(state.setOwners.length, 1, 'release is idempotent')
})

test('dock assembles balloon messages and sends manager-to-icon message data', async () => {
  const { dock, state } = await fake_dock()
  const icon = 0x200040
  await dock.handle(tray_opcode_event(dock, OPCODE.REQUEST_DOCK, icon))
  const text = 'a balloon message spanning more than one chunk'
  const length = new TextEncoder().encode(text).length
  const begin = parse_event(client_message({
    window: dock.window,
    type: dock.atoms._NET_SYSTEM_TRAY_OPCODE,
    format: 32,
    data: tray_balloon_opcode({ timestamp: 1, timeout: 1000, length, id: 5 }),
  }))
  await dock.handle(begin)
  let balloon = null
  for (const chunk of tray_message_data_chunks(text)) balloon = await dock.handle(data_to_dock(dock, chunk))
  assert.deepEqual(balloon, {
    type: 'balloon',
    window: dock.window,
    id: 5,
    timeout: 1000,
    text,
  })
  assert.equal(await dock.handle(data_to_dock(dock, [65])), null)
  state.events.length = 0
  assert.equal(await dock.message(icon, 'hi', { timeout: 500, id: 7 }), true)
  const opcodeEvent = state.events.find((entry) =>
    entry.destination === icon && entry.message_type === dock.atoms._NET_SYSTEM_TRAY_OPCODE
  )
  assert.equal(opcodeEvent.data[1], OPCODE.BEGIN_MESSAGE)
  assert.deepEqual(opcodeEvent.data.slice(2, 5), [500, 2, 7])
  const dataEvent = state.events.find((entry) =>
    entry.destination === icon && entry.message_type === dock.atoms._NET_SYSTEM_TRAY_MESSAGE_DATA
  )
  assert.equal(dataEvent.format, 8)
  assert.deepEqual(dataEvent.data.slice(0, 2), [104, 105])
  assert.equal(await dock.message(0xDEAD, 'x'), false)
  state.events.length = 0
  assert.equal(await dock.message(icon, '', { id: 9 }), true)
  const cancel = state.events.find((entry) => entry.message_type === dock.atoms._NET_SYSTEM_TRAY_OPCODE)
  assert.equal(cancel.data[1], OPCODE.CANCEL_MESSAGE)
  assert.equal(await dock.message(icon, 'x'.repeat(20000)), false)
  assert.equal(state.events.some((entry) => entry.message_type === dock.atoms._NET_SYSTEM_TRAY_MESSAGE_DATA), false)
})
