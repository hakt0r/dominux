// dock — the pure XEmbed state machine: docking, slot layout, message counts,
// event classification and shutdown. No X connection is opened here.

import { test, assert } from 'test:runner'
import { apply_event, create_dock, create_dock_model, OPCODE, tray_request } from '../src/tray/dock.js'
import {
  EVENT,
  FOCUS,
  XEMBED,
  focus_next,
  grab_key,
  request_focus,
  ungrab_key,
  xembed_data,
  tray_balloon_opcode,
  tray_message_data_chunks,
} from '../src/tray/xembed.js'
import {
  EVENT_MASK,
  client_message,
  i16_at,
  parse_event,
  u16_at,
  u32_at,
} from 'rt:x11/wire.js'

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

const u32_reply = (value) => {
  const bytes = new Uint8Array(32)
  bytes[0] = 1
  new DataView(bytes.buffer).setUint32(8, value >>> 0, true)
  return bytes
}

const property_reply = (values, type) => {
  const bytes = new Uint8Array(32 + values.length * 4)
  const view = new DataView(bytes.buffer)
  bytes[0] = 1
  bytes[1] = values.length === 0 ? 0 : 32
  view.setUint32(4, values.length, true)
  view.setUint32(8, values.length === 0 ? 0 : type, true)
  view.setUint32(16, values.length, true)
  values.forEach((value, index) => view.setUint32(32 + index * 4, value >>> 0, true))
  return bytes
}

const fake_x11 = () => {
  const atomIds = new Map()
  const nextAtom = { value: 0x200 }
  const atom_of = (name) => {
    if (!atomIds.has(name)) atomIds.set(name, nextAtom.value++)
    return atomIds.get(name)
  }
  const state = {
    atomIds,
    owners: new Map(),
    setOwners: [],
    properties: new Map(),
    propertyWrites: [],
    eventMasks: new Map(),
    configure: new Map(),
    reparents: [],
    maps: [],
    unmaps: [],
    destroyed: [],
    events: [],
    focus: null,
    replies: [],
    createWindows: [],
    grabs: [],
    ungrabs: [],
  }
  const handle_packet = (packet) => {
    const opcode = packet[0]
    if (opcode === 1) {
      state.createWindows.push({
        window: u32_at(packet, 4),
        parent: u32_at(packet, 8),
        x: i16_at(packet, 12),
        y: i16_at(packet, 14),
        width: u16_at(packet, 16),
        height: u16_at(packet, 18),
        depth: packet[1],
        visual: u32_at(packet, 24),
        background: u32_at(packet, 32),
      })
      return
    }
    if (opcode === 33) {
      state.grabs.push({ keycode: packet[1], window: u32_at(packet, 4), modifiers: u16_at(packet, 8) })
      return
    }
    if (opcode === 34) {
      state.ungrabs.push({ keycode: packet[1], window: u32_at(packet, 4), modifiers: u16_at(packet, 8) })
      return
    }
    if (opcode === 16) {
      const length = u16_at(packet, 4)
      const name = new TextDecoder().decode(packet.subarray(8, 8 + length))
      state.replies.push(u32_reply(atom_of(name)))
      return
    }
    if (opcode === 23) {
      state.replies.push(u32_reply(state.owners.get(u32_at(packet, 4)) ?? 0))
      return
    }
    if (opcode === 22) {
      const window = u32_at(packet, 4)
      const selection = u32_at(packet, 8)
      state.setOwners.push({ window, selection, time: u32_at(packet, 12) })
      if (window === 0) state.owners.delete(selection)
      else state.owners.set(selection, window)
      return
    }
    if (opcode === 20) {
      const window = u32_at(packet, 4)
      const property = u32_at(packet, 8)
      const offset = u32_at(packet, 16)
      const length = u32_at(packet, 20)
      const stored = state.properties.get(`${window}:${property}`)
      if (stored === undefined) {
        state.replies.push(property_reply([], 0))
        return
      }
      const start = Math.min(stored.length, offset)
      const count = Math.min(stored.length - start, length)
      state.replies.push(property_reply(stored.slice(start, start + count), property))
      return
    }
    if (opcode === 18) {
      const window = u32_at(packet, 4)
      const property = u32_at(packet, 8)
      const type = u32_at(packet, 12)
      const format = packet[16]
      const length = u32_at(packet, 20)
      const values = []
      if (format === 32) for (let index = 0; index < length; index++) values.push(u32_at(packet, 24 + index * 4))
      state.propertyWrites.push({ window, property, type, format, values })
      if (format === 32) state.properties.set(`${window}:${property}`, values)
      return
    }
    if (opcode === 2) {
      const window = u32_at(packet, 4)
      const mask = u32_at(packet, 8)
      if ((mask & 0x800) !== 0) state.eventMasks.set(window, u32_at(packet, 12))
      return
    }
    if (opcode === 4) {
      state.destroyed.push(u32_at(packet, 4))
      return
    }
    if (opcode === 7) {
      state.reparents.push({
        window: u32_at(packet, 4),
        parent: u32_at(packet, 8),
        x: i16_at(packet, 12),
        y: i16_at(packet, 14),
      })
      return
    }
    if (opcode === 8) {
      state.maps.push(u32_at(packet, 4))
      return
    }
    if (opcode === 10) {
      state.unmaps.push(u32_at(packet, 4))
      return
    }
    if (opcode === 12) {
      const window = u32_at(packet, 4)
      const mask = u16_at(packet, 8)
      let at = 12
      const values = {}
      if ((mask & 1) !== 0) { values.x = i16_at(packet, at); at += 4 }
      if ((mask & 2) !== 0) { values.y = i16_at(packet, at); at += 4 }
      if ((mask & 4) !== 0) { values.width = u32_at(packet, at); at += 4 }
      if ((mask & 8) !== 0) { values.height = u32_at(packet, at); at += 4 }
      if ((mask & 16) !== 0) { values.border_width = u32_at(packet, at); at += 4 }
      if ((mask & 32) !== 0) { values.sibling = u32_at(packet, at); at += 4 }
      if ((mask & 64) !== 0) { values.stack_mode = u32_at(packet, at); at += 4 }
      state.configure.set(window, values)
      return
    }
    if (opcode === 42) {
      state.focus = { revert_to: packet[1], focus: u32_at(packet, 4), time: u32_at(packet, 8) }
      return
    }
    if (opcode === 25) {
      const event = packet.subarray(12, 44)
      const format = event[1]
      const data = format === 8
        ? Array.from(event.subarray(12, 32))
        : format === 16
          ? Array.from({ length: 10 }, (_, index) => u16_at(event, 12 + index * 2))
          : Array.from({ length: 5 }, (_, index) => u32_at(event, 12 + index * 4))
      state.events.push({
        destination: u32_at(packet, 4),
        event_mask: u32_at(packet, 8),
        type: event[0],
        window: u32_at(event, 4),
        message_type: u32_at(event, 8),
        format,
        data,
      })
    }
  }
  const channel = {
    send: async (bytes) => {
      let at = 0
      while (at + 4 <= bytes.length) {
        const length = u16_at(bytes, at + 2) * 4
        if (length < 4) break
        handle_packet(bytes.subarray(at, at + length))
        at += length
      }
    },
    read_packet: async () => {
      if (state.replies.length === 0) throw new Error('fake x11: no reply queued')
      return state.replies.shift()
    },
  }
  return { channel, state }
}

const fake_dock = async ({ width = 96, height = 24, visual = 0x21, depth = 24, argb_visual = 0, overflow = 'reject', channel = null, state = null } = {}) => {
  const fake = channel === null ? fake_x11() : { channel, state }
  const dock = await create_dock({
    channel: fake.channel,
    root: 0x100,
    parent: 0x200,
    id_base: 0x400,
    screen: 0,
    x: 10,
    y: 2,
    width,
    height,
    background: 0x112233,
    visual,
    depth,
    argb_visual,
    overflow,
  })
  return { dock, state: fake.state, channel: fake.channel }
}

const tray_opcode_event = (dock, opcode, window, data1 = 0, data2 = 0) =>
  parse_event(client_message({
    window: dock.window,
    type: dock.atoms._NET_SYSTEM_TRAY_OPCODE,
    format: 32,
    data: [0, opcode, window, data1, data2],
  }))

const xembed_to_dock = (dock, data) =>
  parse_event(client_message({
    window: dock.window, type: dock.atoms._XEMBED, format: 32, data,
  }))

const data_to_dock = (dock, chunk) =>
  parse_event(client_message({
    window: dock.window,
    type: dock.atoms._NET_SYSTEM_TRAY_MESSAGE_DATA,
    format: 8,
    data: chunk,
  }))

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
    window: icon, parent: dock.window, x: 0, y: 0,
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
      entry.data[1] === XEMBED.WINDOW_ACTIVATE))
  }
  state.events.length = 0
  const requested = await dock.handle(xembed_to_dock(dock, request_focus({ timestamp: 7 })))
  assert.equal(requested.type, 'request_focus')
  assert.equal(requested.window, first)
  assert.deepEqual(state.focus, { revert_to: 2, focus: first, time: 7 })
  assert.ok(state.events.some((entry) =>
    entry.destination === first && entry.message_type === dock.atoms._XEMBED &&
    entry.data[1] === XEMBED.FOCUS_IN && entry.data[2] === FOCUS.CURRENT))
  state.events.length = 0
  const next = await dock.handle(xembed_to_dock(dock, focus_next({ timestamp: 8 })))
  assert.equal(next.type, 'focus_in')
  assert.equal(next.window, second)
  assert.equal(next.detail, FOCUS.FIRST)
  assert.equal(state.focus.focus, second)
  assert.ok(state.events.some((entry) =>
    entry.destination === first && entry.message_type === dock.atoms._XEMBED && entry.data[1] === XEMBED.FOCUS_OUT))
  assert.ok(state.events.some((entry) =>
    entry.destination === second && entry.message_type === dock.atoms._XEMBED &&
    entry.data[1] === XEMBED.FOCUS_IN && entry.data[2] === FOCUS.FIRST))
  state.events.length = 0
  await dock.set_active(false)
  assert.ok(state.events.some((entry) =>
    entry.destination === second && entry.message_type === dock.atoms._XEMBED &&
    entry.data[1] === XEMBED.WINDOW_DEACTIVATE))
  assert.ok(state.events.some((entry) =>
    entry.destination === second && entry.message_type === dock.atoms._XEMBED && entry.data[1] === XEMBED.FOCUS_OUT))
})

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
  assert.ok(state.events.some((entry) =>
    entry.destination === icon && entry.data[1] === XEMBED.FOCUS_OUT))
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
    entry.data[1] === XEMBED.WINDOW_DEACTIVATE))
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
    entry.data[1] === XEMBED.WINDOW_DEACTIVATE))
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
    type: 'balloon', window: dock.window, id: 5, timeout: 1000, text,
  })
  assert.equal(await dock.handle(data_to_dock(dock, [65])), null)
  state.events.length = 0
  assert.equal(await dock.message(icon, 'hi', { timeout: 500, id: 7 }), true)
  const opcodeEvent = state.events.find((entry) =>
    entry.destination === icon && entry.message_type === dock.atoms._NET_SYSTEM_TRAY_OPCODE)
  assert.equal(opcodeEvent.data[1], OPCODE.BEGIN_MESSAGE)
  assert.deepEqual(opcodeEvent.data.slice(2, 5), [500, 2, 7])
  const dataEvent = state.events.find((entry) =>
    entry.destination === icon && entry.message_type === dock.atoms._NET_SYSTEM_TRAY_MESSAGE_DATA)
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
