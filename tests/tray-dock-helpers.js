// dock — the pure XEmbed state machine: docking, slot layout, message counts,
// event classification and shutdown. No X connection is opened here.

import { create_dock } from '../src/tray/dock.js'
import { client_message, i16_at, parse_event, u16_at, u32_at } from 'rt:x11/wire.js'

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
      if (format === 32) { for (let index = 0; index < length; index++) values.push(u32_at(packet, 24 + index * 4)) }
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
      if ((mask & 1) !== 0) {
        values.x = i16_at(packet, at)
        at += 4
      }
      if ((mask & 2) !== 0) {
        values.y = i16_at(packet, at)
        at += 4
      }
      if ((mask & 4) !== 0) {
        values.width = u32_at(packet, at)
        at += 4
      }
      if ((mask & 8) !== 0) {
        values.height = u32_at(packet, at)
        at += 4
      }
      if ((mask & 16) !== 0) {
        values.border_width = u32_at(packet, at)
        at += 4
      }
      if ((mask & 32) !== 0) {
        values.sibling = u32_at(packet, at)
        at += 4
      }
      if ((mask & 64) !== 0) {
        values.stack_mode = u32_at(packet, at)
        at += 4
      }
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

const fake_dock = async (
  {
    width = 96,
    height = 24,
    visual = 0x21,
    depth = 24,
    argb_visual = 0,
    overflow = 'reject',
    channel = null,
    state = null,
  } = {},
) => {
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
    window: dock.window,
    type: dock.atoms._XEMBED,
    format: 32,
    data,
  }))

const data_to_dock = (dock, chunk) =>
  parse_event(client_message({
    window: dock.window,
    type: dock.atoms._NET_SYSTEM_TRAY_MESSAGE_DATA,
    format: 8,
    data: chunk,
  }))

export {
  atoms,
  data_to_dock,
  DOCK_WINDOW,
  fake_dock,
  fake_x11,
  notify,
  OPCODE_ATOM,
  opcode_event,
  property_reply,
  tray_opcode_event,
  u32_reply,
  xembed_to_dock,
}
