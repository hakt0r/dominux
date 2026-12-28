// mesh-e2e — two in-process mesh services on two fake local X displays,
// exercising the real service loop: share/open over mesh/control, damage
// frames and acks, proxy input → source injection, text clipboard in both
// directions and retargeting a view with move.

import { test, assert } from 'test:runner'
import { mkdir, remove } from 'rt:io'
import { create_manager } from '../src/mesh/manager.js'
import { start_mesh } from '../src/subsystems/mesh/index.js'
import { control_path, control_request } from '../src/mesh/control.js'
import { create_source } from '../src/mesh/source.js'
import { encode_token } from '../src/mesh/config.js'

const ROOT = 0x7b
const SOURCE_XID = 0x400001
const WINDOW = 'desktop-a/1/0x400001'
const TOKEN = encode_token(Uint8Array.from({ length: 32 }, (_, index) => index + 1))
const DAMAGE_MAJOR = 130
const DAMAGE_FIRST_EVENT = 80
const XI_MAJOR = 131
const XTEST_MAJOR = 132

const CREATE_WINDOW = 1
const CHANGE_ATTRIBUTES = 2
const DESTROY_WINDOW = 4
const MAP_WINDOW = 8
const CONFIGURE_WINDOW = 12
const GET_GEOMETRY = 14
const QUERY_TREE = 15
const INTERN_ATOM = 16
const CHANGE_PROPERTY = 18
const DELETE_PROPERTY = 19
const GET_PROPERTY = 20
const SET_SELECTION_OWNER = 22
const GET_SELECTION_OWNER = 23
const CONVERT_SELECTION = 24
const SEND_EVENT = 25
const GRAB_POINTER = 26
const UNGRAB_POINTER = 27
const GET_WINDOW_ATTRIBUTES = 3
const GET_INPUT_FOCUS = 43
const PUT_IMAGE = 72
const GET_IMAGE = 73
const QUERY_EXTENSION = 98
const GET_KEYBOARD_MAPPING = 101

const WINDOW_META = {
  window: WINDOW,
  title: 'Terminal',
  class: ['xterm', 'XTerm'],
  geometry: { x: 0, y: 0, width: 16, height: 12, border: 0 },
  override_redirect: false,
  transient_for: null,
  wm_type: 'normal',
  size_hints: { min_w: 0, min_h: 0, max_w: 0, max_h: 0 },
  parent: null,
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const u32_at = (bytes, offset) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, true)
const u16_at = (bytes, offset) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(offset, true)
const i16_at = (bytes, offset) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt16(offset, true)
const i32_at = (bytes, offset) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt32(offset, true)
const u32_bytes = (values) => {
  const out = new Uint8Array(values.length * 4)
  const view = new DataView(out.buffer)
  values.forEach((value, index) => view.setUint32(index * 4, value >>> 0, true))
  return out
}
const concat = (parts) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}
const reply = (data = 0, size = 32) => {
  const bytes = new Uint8Array(size)
  bytes[0] = 1
  bytes[1] = data
  return bytes
}
const error_reply = () => {
  const bytes = new Uint8Array(32)
  bytes[0] = 0
  bytes[1] = 3
  return bytes
}

const fake_shim = () => {
  const buffers = new Map()
  const mappings = new Map()
  let next_fd = 10
  let next_pointer = 1_000_000
  const mapping_of = (at) => {
    for (const [base, entry] of mappings) {
      if (at >= base && at < base + entry.size) return { base, entry }
    }
    return null
  }
  return {
    async memfd_create(name, size) {
      const fd = next_fd++
      buffers.set(fd, new Uint8Array(size))
      return fd
    },
    async mmap(size, prot, flags, fd) {
      const pointer = next_pointer
      next_pointer += size + 16
      mappings.set(pointer, { fd, size })
      return pointer
    },
    async munmap(pointer) {
      mappings.delete(pointer)
      return 0
    },
    async close(fd) {
      buffers.delete(fd)
      return 0
    },
    async ptr_offset(pointer, offset) {
      return pointer + offset
    },
    async write_bytes(at, bytes) {
      const found = mapping_of(at)
      if (found === null) return new Error('write outside a mapping')
      buffers.get(found.entry.fd).set(bytes, at - found.base)
      return bytes.length
    },
    async read_bytes(pointer, length) {
      const entry = mappings.get(pointer)
      if (entry === undefined) throw new Error('read from an unmapped pointer')
      return buffers.get(entry.fd).slice(0, length)
    },
  }
}

const create_fake_display = ({ host, display }) => {
  const state = {
    host,
    display,
    atoms: new Map(),
    names: new Map(),
    next_atom: 0x100,
    windows: new Map(),
    properties: new Map(),
    selection_owners: new Map(),
    damages: new Map(),
    subtractions: [],
    devices: [
      { id: 2, use: 1, attachment: 3, name: 'Virtual core pointer' },
      { id: 3, use: 2, attachment: 2, name: 'Virtual core keyboard' },
    ],
    next_master: 10,
    tree: [],
    created: [],
    destroyed: [],
    put_images: [],
    warps: [],
    focus: [],
    fake_inputs: [],
    hierarchy: [],
    selection_calls: [],
    sent_events: [],
    connections: [],
  }

  const atom_of = (name) => {
    if (state.atoms.has(name)) return state.atoms.get(name)
    const id = state.next_atom++
    state.atoms.set(name, id)
    state.names.set(id, name)
    return id
  }
  const property_map = (window) => {
    if (!state.properties.has(window)) state.properties.set(window, new Map())
    return state.properties.get(window)
  }
  const set_bytes = (window, name, type, format, data) => {
    const type_atom = typeof type === 'number' ? type : atom_of(type)
    property_map(window).set(atom_of(name), { type: type_atom, format, data: Uint8Array.from(data) })
  }
  const set_u32 = (window, name, type, values) => set_bytes(window, name, type, 32, u32_bytes(values))
  const set_text = (window, name, type, text) => set_bytes(window, name, type, 8, encoder.encode(text))
  const set_pixels = (window, paint) => {
    const record = state.windows.get(window)
    if (record === undefined) return
    for (let y = 0; y < record.height; y++) {
      for (let x = 0; x < record.width; x++) {
        const at = (y * record.width + x) * 4
        record.pixels.set(paint(x, y), at)
      }
    }
  }
  const add_window = (xid, options = {}) => {
    const width = options.width ?? 10
    const height = options.height ?? 10
    const record = {
      window: xid,
      x: options.x ?? 0,
      y: options.y ?? 0,
      width,
      height,
      border: options.border ?? 0,
      depth: 24,
      map_state: options.map_state ?? 2,
      override_redirect: options.override_redirect === true,
      event_mask: 0,
      pixels: new Uint8Array(width * height * 4),
    }
    state.windows.set(xid, record)
    return record
  }

  const property_reply = (window, property, type, offset, length) => {
    const record = property_map(window).get(property)
    if (record === undefined || (type !== 0 && record.type !== type)) return reply(0, 32)
    const unit = record.format === 32 ? 4 : record.format === 16 ? 2 : 1
    const start = offset * 4
    const available = Math.max(0, record.data.length - start)
    const wanted = Math.min(available, length * 4)
    const count = Math.floor(wanted / unit)
    const data = record.data.subarray(start, start + count * unit)
    const bytes = reply(record.format, 32 + data.length + ((4 - (data.length & 3)) & 3))
    bytes.set(u32_bytes([record.type]), 8)
    bytes.set(u32_bytes([record.data.length - (start + data.length)]), 12)
    bytes.set(u32_bytes([count]), 16)
    bytes.set(data, 32)
    return bytes
  }

  const keymap_reply = () => {
    const keysyms = 64 * 2
    const bytes = reply(0, 32 + keysyms * 4)
    bytes[1] = 2
    const view = new DataView(bytes.buffer)
    for (let key = 0; key < 64; key++) {
      view.setUint32(32 + (key * 2) * 4, 0x61 + (key % 26), true)
      view.setUint32(32 + (key * 2 + 1) * 4, 0x41 + (key % 26), true)
    }
    return bytes
  }

  const devices_reply = () => {
    const header = reply(0, 32)
    new DataView(header.buffer).setUint16(8, state.devices.length, true)
    const entries = state.devices.map((device) => {
      const name = encoder.encode(device.name)
      const padded = new Uint8Array((4 - (name.length & 3)) & 3)
      const head = new Uint8Array(12)
      const view = new DataView(head.buffer)
      view.setUint16(0, device.id, true)
      view.setUint16(2, device.use, true)
      view.setUint16(4, device.attachment, true)
      view.setUint16(6, 0, true)
      view.setUint16(8, name.length, true)
      head[10] = 1
      return concat([head, name, padded])
    })
    return concat([header, ...entries])
  }

  const roundtrip = async (connection, packet) => {
    const opcode = packet[0]
    const data = packet[1]
    if (opcode === QUERY_EXTENSION) {
      const length = u16_at(packet, 4)
      const name = decoder.decode(packet.subarray(8, 8 + length))
      const bytes = reply(0, 32)
      if (name === 'DAMAGE') {
        bytes[8] = 1
        bytes[9] = DAMAGE_MAJOR
        bytes[10] = DAMAGE_FIRST_EVENT
      } else if (name === 'XInputExtension') {
        bytes[8] = 1
        bytes[9] = XI_MAJOR
      } else if (name === 'XTEST') {
        bytes[8] = 1
        bytes[9] = XTEST_MAJOR
      }
      return bytes
    }
    if (opcode === INTERN_ATOM) {
      const length = u16_at(packet, 4)
      const name = decoder.decode(packet.subarray(8, 8 + length))
      const bytes = reply(0, 32)
      bytes.set(u32_bytes([atom_of(name)]), 8)
      return bytes
    }
    if (opcode === GET_WINDOW_ATTRIBUTES) {
      const window = u32_at(packet, 4)
      const record = state.windows.get(window)
      if (record === undefined) return error_reply()
      const bytes = reply(0, 44)
      bytes.set(u32_bytes([0x21]), 8)
      bytes.set(Uint8Array.of(1, 0), 12)
      bytes[26] = record.map_state
      bytes[27] = record.override_redirect ? 1 : 0
      return bytes
    }
    if (opcode === GET_GEOMETRY) {
      const window = u32_at(packet, 4)
      const record = state.windows.get(window)
      if (record === undefined) return error_reply()
      const bytes = reply(record.depth, 32)
      const view = new DataView(bytes.buffer)
      view.setUint32(8, ROOT, true)
      view.setInt16(12, record.x, true)
      view.setInt16(14, record.y, true)
      view.setUint16(16, record.width, true)
      view.setUint16(18, record.height, true)
      view.setUint16(20, record.border, true)
      return bytes
    }
    if (opcode === GET_PROPERTY) {
      return property_reply(u32_at(packet, 4), u32_at(packet, 8), u32_at(packet, 12), u32_at(packet, 16), u32_at(packet, 20))
    }
    if (opcode === QUERY_TREE) {
      const window = u32_at(packet, 4)
      const children = window === ROOT ? state.tree : []
      const bytes = reply(0, 32 + children.length * 4)
      const view = new DataView(bytes.buffer)
      view.setUint32(8, ROOT, true)
      view.setUint32(12, window === ROOT ? 0 : ROOT, true)
      view.setUint16(16, children.length, true)
      children.forEach((child, index) => view.setUint32(32 + index * 4, child, true))
      return bytes
    }
    if (opcode === GET_IMAGE) {
      const drawable = u32_at(packet, 4)
      const x = i16_at(packet, 8)
      const y = i16_at(packet, 10)
      const width = u16_at(packet, 12)
      const height = u16_at(packet, 14)
      const record = state.windows.get(drawable)
      if (record === undefined) return error_reply()
      const bytes = reply(record.depth, 32 + width * height * 4)
      bytes.set(u32_bytes([0x21]), 8)
      for (let row = 0; row < height; row++) {
        for (let column = 0; column < width; column++) {
          const source_x = Math.max(0, Math.min(record.width - 1, x + column))
          const source_y = Math.max(0, Math.min(record.height - 1, y + row))
          const from = (source_y * record.width + source_x) * 4
          const to = 32 + (row * width + column) * 4
          bytes.set(record.pixels.subarray(from, from + 4), to)
        }
      }
      return bytes
    }
    if (opcode === GET_KEYBOARD_MAPPING) return keymap_reply()
    if (opcode === GET_SELECTION_OWNER) {
      const selection = u32_at(packet, 4)
      const bytes = reply(0, 32)
      bytes.set(u32_bytes([state.selection_owners.get(selection) ?? 0]), 8)
      return bytes
    }
    if (opcode === GRAB_POINTER) return reply(0, 32)
    if (opcode === GET_INPUT_FOCUS) return reply(0, 32)
    if (opcode === DAMAGE_MAJOR && data === 0) {
      const bytes = reply(0, 32)
      bytes.set(u32_bytes([1]), 8)
      bytes.set(u32_bytes([1]), 12)
      return bytes
    }
    if (opcode === XI_MAJOR) {
      if (data === 47) {
        const bytes = reply(0, 32)
        const view = new DataView(bytes.buffer)
        view.setUint16(8, 2, true)
        view.setUint16(10, 4, true)
        return bytes
      }
      if (data === 48) return devices_reply()
    }
    return reply(0, 32)
  }

  const send = async (connection, packet) => {
    const opcode = packet[0]
    const data = packet[1]
    if (opcode === CREATE_WINDOW) {
      const window = u32_at(packet, 4)
      const parent = u32_at(packet, 8)
      let pos = 32
      const mask = u32_at(packet, 28)
      let override = false
      let event_mask = 0
      if ((mask & 0x0002) !== 0) pos += 4
      if ((mask & 0x0200) !== 0) {
        override = u32_at(packet, pos) === 1
        pos += 4
      }
      if ((mask & 0x0800) !== 0) event_mask = u32_at(packet, pos)
      const record = add_window(window, {
        x: i16_at(packet, 12), y: i16_at(packet, 14),
        width: u16_at(packet, 16), height: u16_at(packet, 18),
        border: u16_at(packet, 20), override_redirect: override, map_state: 0,
      })
      record.parent = parent
      record.event_mask = event_mask
      state.created.push({ window, parent, role: connection.role })
      return
    }
    if (opcode === DESTROY_WINDOW) {
      const window = u32_at(packet, 4)
      state.windows.delete(window)
      state.destroyed.push({ window, role: connection.role })
      return
    }
    if (opcode === MAP_WINDOW) {
      const record = state.windows.get(u32_at(packet, 4))
      if (record !== undefined) record.map_state = 2
      return
    }
    if (opcode === CONFIGURE_WINDOW) {
      const record = state.windows.get(u32_at(packet, 4))
      const mask = u16_at(packet, 8)
      let pos = 12
      for (const [bit, key] of [[1, 'x'], [2, 'y'], [4, 'width'], [8, 'height'], [16, 'border']]) {
        if ((mask & bit) === 0) continue
        const value = (key === 'x' || key === 'y') ? i32_at(packet, pos) : u32_at(packet, pos)
        if (record !== undefined) record[key] = value
        pos += 4
      }
      return
    }
    if (opcode === CHANGE_ATTRIBUTES) {
      const record = state.windows.get(u32_at(packet, 4))
      const mask = u32_at(packet, 8)
      if (record !== undefined && (mask & 0x800) !== 0) record.event_mask = u32_at(packet, 12)
      return
    }
    if (opcode === CHANGE_PROPERTY) {
      const window = u32_at(packet, 4)
      const property = u32_at(packet, 8)
      const type = u32_at(packet, 12)
      const format = packet[16]
      const count = u32_at(packet, 20)
      const unit = format === 32 ? 4 : format === 16 ? 2 : 1
      property_map(window).set(property, { type, format, data: packet.slice(24, 24 + count * unit) })
      return
    }
    if (opcode === DELETE_PROPERTY) {
      property_map(u32_at(packet, 4)).delete(u32_at(packet, 8))
      return
    }
    if (opcode === SET_SELECTION_OWNER) {
      const window = u32_at(packet, 4)
      const selection = u32_at(packet, 8)
      state.selection_owners.set(selection, window)
      state.selection_calls.push({ window, selection, role: connection.role })
      return
    }
    if (opcode === CONVERT_SELECTION) {
      state.selection_calls.push({
        convert: true, requestor: u32_at(packet, 4), selection: u32_at(packet, 8),
        target: u32_at(packet, 12), property: u32_at(packet, 16),
      })
      return
    }
    if (opcode === SEND_EVENT) {
      state.sent_events.push({ destination: u32_at(packet, 4), event: packet.slice(12, 44) })
      return
    }
    if (opcode === PUT_IMAGE) {
      const drawable = u32_at(packet, 4)
      const width = u16_at(packet, 12)
      const height = u16_at(packet, 14)
      const dst_x = i16_at(packet, 16)
      const dst_y = i16_at(packet, 18)
      const bytes = packet.slice(24)
      state.put_images.push({ window: drawable, width, height, x: dst_x, y: dst_y, depth: packet[21], bytes })
      const record = state.windows.get(drawable)
      if (record !== undefined) {
        for (let row = 0; row < height; row++) {
          const target_y = dst_y + row
          if (target_y < 0 || target_y >= record.height) continue
          for (let column = 0; column < width; column++) {
            const target_x = dst_x + column
            if (target_x < 0 || target_x >= record.width) continue
            const from = (row * width + column) * 4
            const to = (target_y * record.width + target_x) * 4
            record.pixels.set(bytes.subarray(from, from + 4), to)
          }
        }
      }
      return
    }
    if (opcode === DAMAGE_MAJOR) {
      if (data === 1) {
        const damage = u32_at(packet, 4)
        state.damages.set(damage, { drawable: u32_at(packet, 8), level: packet[12] })
      } else if (data === 2) {
        state.damages.delete(u32_at(packet, 4))
      } else if (data === 3) {
        state.subtractions.push(u32_at(packet, 4))
      }
      return
    }
    if (opcode === XI_MAJOR) {
      if (data === 43) {
        const count = u16_at(packet, 4)
        let pos = 8
        for (let index = 0; index < count; index++) {
          const kind = u16_at(packet, pos)
          const words = u16_at(packet, pos + 2)
          if (kind === 1) {
            const name_length = u16_at(packet, pos + 4)
            const name = decoder.decode(packet.subarray(pos + 8, pos + 8 + name_length))
            const pointer = state.next_master++
            const keyboard = state.next_master++
            state.devices.push({ id: pointer, use: 1, attachment: keyboard, name })
            state.devices.push({ id: keyboard, use: 2, attachment: pointer, name })
            state.hierarchy.push({ kind: 'add', name, pointer, keyboard })
          }
          pos += Math.max(1, words) * 4
        }
      } else if (data === 41) {
        state.warps.push({
          deviceid: u16_at(packet, 32),
          window: u32_at(packet, 8),
          x: i32_at(packet, 24) / 65536,
          y: i32_at(packet, 28) / 65536,
        })
      } else if (data === 49) {
        state.focus.push({ window: u32_at(packet, 4), deviceid: u16_at(packet, 12) })
      }
      return
    }
    if (opcode === 41) {
      state.warps.push({
        core: true, window: u32_at(packet, 8), x: i16_at(packet, 20), y: i16_at(packet, 22),
      })
      return
    }
    if (opcode === 42) {
      state.focus.push({ window: u32_at(packet, 4) })
      return
    }
    if (opcode === XTEST_MAJOR && data === 2) {
      state.fake_inputs.push({
        type: packet[4], detail: packet[5], deviceid: packet[35], x: i16_at(packet, 24), y: i16_at(packet, 26),
      })
      return
    }
    if (opcode === UNGRAB_POINTER) return
  }

  const connection = (role, options = {}) => {
    const index = state.connections.length
    const conn = {
      role,
      display: state,
      root: ROOT,
      id_base: options.id_base ?? (0x400000 + index * 0x200000),
      id_mask: 0x1fffff,
      depth: 24,
      image_byte_order: 0,
      min_keycode: 8,
      max_keycode: 255,
      max_request: 65535,
      shim: fake_shim(),
      sent: [],
      roundtrips: [],
      pumped: [],
      closed: false,
      atom: atom_of,
      async intern_atoms(names) {
        const out = {}
        for (const name of names) out[name] = atom_of(name)
        return out
      },
      async send(packet) {
        conn.sent.push(packet)
        await send(conn, packet)
        return packet.length
      },
      async roundtrip(packet) {
        conn.roundtrips.push(packet)
        return roundtrip(conn, packet)
      },
      async pump() {
        return conn.pumped.splice(0)
      },
      async close() {
        conn.closed = true
        return null
      },
    }
    state.connections.push(conn)
    return conn
  }

  const setup_source_window = (xid = SOURCE_XID) => {
    const record = add_window(xid, { x: 0, y: 0, width: 16, height: 12, map_state: 2 })
    set_pixels(xid, (x, y) => [x & 0xff, y & 0xff, 7, 0])
    set_text(xid, '_NET_WM_NAME', 'UTF8_STRING', 'Terminal')
    set_text(xid, 'WM_NAME', 'STRING', 'Terminal')
    set_bytes(xid, 'WM_CLASS', 'STRING', 8, encoder.encode('xterm\0XTerm\0'))
    set_u32(xid, '_NET_WM_WINDOW_TYPE', 'ATOM', [atom_of('_NET_WM_WINDOW_TYPE_NORMAL')])
    set_u32(ROOT, '_NET_CLIENT_LIST', 'WINDOW', [xid])
    state.tree = [xid]
    return record
  }

  return {
    state,
    connection,
    atom_of,
    set_bytes,
    set_u32,
    set_text,
    set_pixels,
    add_window,
    setup_source_window,
    push_event(conn, event) {
      conn.pumped.push(event)
    },
    atom_id(name) {
      return state.atoms.get(name) ?? 0
    },
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const wait_for = async (predicate, timeout_ms = 4000) => {
  const deadline = Date.now() + timeout_ms
  while (Date.now() < deadline) {
    if (await Promise.resolve(predicate())) return true
    await sleep(5)
  }
  return false
}

const peer_config = (address, extra = {}) => ({
  address, token: TOKEN, allow_input: true, allow_clipboard: true, ...extra,
})

const temp_root = async (label) => {
  const root = `/tmp/dm-mesh-e2e-${label}-${Date.now()}`
  await mkdir(root)
  return root
}

await test('two displays: share, open, frames, acks, input, clipboard and move end to end', async () => {
  const roots = []
  const services = []
  const managers = []
  try {
    const displayA = create_fake_display({ host: 'desktop-a', display: ':1' })
    const displayB = create_fake_display({ host: 'laptop', display: ':2' })
    displayA.setup_source_window()
    const connA = {
      source: displayA.connection('source'),
      proxy: displayA.connection('proxy'),
      inject: displayA.connection('inject'),
      clipboard: displayA.connection('clipboard'),
    }
    const connB = {
      source: displayB.connection('source'),
      proxy: displayB.connection('proxy'),
      inject: displayB.connection('inject'),
      clipboard: displayB.connection('clipboard'),
    }

    const rootA = await temp_root('a')
    roots.push(rootA)
    const handleA = await start_mesh({ runtime: rootA }, {
      config: {
        id: 'desktop-a',
        displays: [':1'],
        listen: '127.0.0.1:7444',
        peers: { laptop: peer_config('127.0.0.1:1') },
      },
      manager_options: { port: 0, connect_timeout_ms: 2000 },
      x_connections: connA,
      x_clipboard_options: {},
      loop_interval_ms: 10,
      runtime: rootA,
    })
    assert.ok(!(handleA instanceof Error), handleA?.message)
    services.push(handleA)
    const portA = handleA.manager.listener.port
    assert.ok(portA > 0)

    const managerC = create_manager({
      config: {
        id: 'tablet',
        displays: [':2'],
        listen: '127.0.0.1:7444',
        peers: { laptop: peer_config('127.0.0.1:1') },
      },
      source: create_source({
        windows: [WINDOW_META],
        subscribe: async () => ({ ok: true, meta: WINDOW_META }),
      }),
      port: 0,
      connect_timeout_ms: 2000,
    })
    managers.push(managerC)
    const startedC = await managerC.start()
    assert.ok(startedC.ok, JSON.stringify(startedC.errors ?? startedC.message))
    const portC = startedC.port
    assert.ok((await managerC.share({ window: WINDOW, peers: ['laptop'] })).ok)

    const rootB = await temp_root('b')
    roots.push(rootB)
    const handleB = await start_mesh({ runtime: rootB }, {
      config: {
        id: 'laptop',
        displays: [':2'],
        listen: '127.0.0.1:7444',
        peers: {
          'desktop-a': peer_config(`127.0.0.1:${portA}`),
          tablet: peer_config(`127.0.0.1:${portC}`),
        },
      },
      manager_options: { port: 0, connect_timeout_ms: 2000 },
      x_connections: connB,
      x_clipboard_options: {},
      loop_interval_ms: 10,
      runtime: rootB,
    })
    assert.ok(!(handleB instanceof Error), handleB?.message)
    services.push(handleB)

    const controlA = control_path(rootA)
    const controlB = control_path(rootB)

    const statusA = await control_request({ path: controlA, request: { id: 1, op: 'status' } })
    assert.equal(statusA.ok, true)
    assert.equal(statusA.node, 'desktop-a')
    assert.equal(statusA.mdns.enabled, false)
    const listA = await control_request({ path: controlA, request: { id: 2, op: 'list' } })
    assert.equal(listA.ok, true)
    assert.ok(listA.windows.some((entry) => entry.window === WINDOW && entry.title === 'Terminal'))

    const shared = await control_request({
      path: controlA, request: { id: 3, op: 'share', window: '0x400001', peers: ['laptop'] },
    })
    assert.equal(shared.ok, true, shared.error)
    assert.equal(shared.window, WINDOW)

    const opened = await control_request({
      path: controlB, request: { id: 4, op: 'open', peer: 'desktop-a', window: WINDOW },
    })
    assert.equal(opened.ok, true, opened.error)
    assert.equal(opened.peer, 'desktop-a')
    assert.ok(await wait_for(() => handleB.manager.proxy.get(WINDOW)?.frames >= 1), 'initial frame presented')
    assert.ok(await wait_for(() => handleA.manager.session_for('laptop') !== null))
    const sessionA = handleA.manager.session_for('laptop')
    assert.ok(await wait_for(() => sessionA.peer.subscriptions.get(WINDOW)?.lastAckSerial >= 1 &&
      sessionA.peer.subscriptions.get(WINDOW)?.outstanding === null), 'initial frame acked')
    const proxyXid = handleB.manager.proxy.backend.local_xid(WINDOW)
    assert.ok(proxyXid > 0)
    const images = displayB.state.put_images.filter((entry) => entry.window === proxyXid)
    assert.ok(images.length >= 1, 'the proxy presented pixels with PutImage')
    assert.equal(images[0].width, 16)
    assert.equal(images[0].height, 12)
    assert.deepEqual([...images[0].bytes.subarray(0, 8)], [0, 0, 7, 0xff, 1, 0, 7, 0xff])

    const damageId = [...displayA.state.damages.keys()][0]
    assert.ok(damageId !== undefined, 'source subscribed with DAMAGE')
    displayA.push_event(connA.source, {
      kind: 'damage', type: DAMAGE_FIRST_EVENT, damage: damageId,
      drawable: SOURCE_XID, window: SOURCE_XID,
      rect: { x: 1, y: 1, w: 2, h: 2 }, area: { x: 1, y: 1, width: 2, height: 2 },
    })
    assert.ok(await wait_for(() => handleB.manager.proxy.get(WINDOW)?.frames >= 2), 'damage frame presented')
    assert.equal(handleB.manager.proxy.get(WINDOW).last_frame.full, false)
    assert.deepEqual(handleB.manager.proxy.get(WINDOW).last_frame.rects, [{ x: 1, y: 1, w: 2, h: 2 }])
    assert.ok(await wait_for(() => sessionA.peer.subscriptions.get(WINDOW)?.lastAckSerial >= 2 &&
      sessionA.peer.subscriptions.get(WINDOW)?.outstanding === null), 'damage frame acked')
    assert.ok(displayA.state.subtractions.includes(damageId), 'damage was subtracted after capture')

    displayB.push_event(connB.proxy, { type: 6, detail: 0, time: 0, root: ROOT, window: proxyXid, child: 0, x: 5, y: 6, state: 0 })
    displayB.push_event(connB.proxy, { type: 4, detail: 1, time: 0, root: ROOT, window: proxyXid, child: 0, x: 7, y: 8, state: 0 })
    displayB.push_event(connB.proxy, { type: 5, detail: 1, time: 0, root: ROOT, window: proxyXid, child: 0, x: 7, y: 8, state: 0 })
    displayB.push_event(connB.proxy, { type: 2, keycode: 8, time: 0, root: ROOT, window: proxyXid, child: 0, x: 7, y: 8, state: 0 })
    displayB.push_event(connB.proxy, { type: 3, keycode: 8, time: 0, root: ROOT, window: proxyXid, child: 0, x: 7, y: 8, state: 0 })
    displayB.push_event(connB.proxy, { type: 9, detail: 0, window: proxyXid, event: proxyXid, mode: 0, time: 0 })
    assert.ok(await wait_for(() => displayA.state.fake_inputs.some((entry) =>
      entry.type === 4 && entry.detail === 1 && entry.deviceid === 10)), 'button press reached the source virtual pointer')
    assert.ok(await wait_for(() => displayA.state.fake_inputs.some((entry) =>
      entry.type === 5 && entry.detail === 1 && entry.deviceid === 10)), 'button release reached the source')
    assert.ok(await wait_for(() => displayA.state.fake_inputs.some((entry) =>
      entry.type === 2 && entry.detail === 8 && entry.deviceid === 11)), 'key press reached the source virtual keyboard')
    assert.ok(displayA.state.warps.some((entry) => entry.deviceid === 10 && entry.window === SOURCE_XID &&
      Math.round(entry.x) === 7 && Math.round(entry.y) === 8), 'motion/button warped the virtual pointer')
    assert.ok(displayA.state.focus.some((entry) => entry.window === SOURCE_XID && entry.deviceid === 11), 'focus used the virtual keyboard')
    assert.equal(handleA.manager.input.injected().length >= 5, true)

    const localCopy = await handleA.manager.clipboard.on_local_data({
      selection: 'CLIPBOARD', mime: 'UTF8_STRING', text: 'hello from A',
    })
    assert.equal(localCopy.ok, true, JSON.stringify(localCopy.errors))
    assert.ok(await wait_for(() => handleB.manager.clipboard.text('CLIPBOARD') === 'hello from A'), 'B received A clipboard')
    assert.equal(handleB.manager.clipboard.x_clipboard.local('CLIPBOARD').text, 'hello from A')
    const clipboardAtomB = displayB.atom_id('CLIPBOARD')
    assert.equal(displayB.state.selection_owners.get(clipboardAtomB), handleB.clipboard_adapter.window_id)

    const remoteCopy = await handleB.manager.clipboard.on_local_data({
      selection: 'CLIPBOARD', mime: 'UTF8_STRING', text: 'copy from B',
    })
    assert.equal(remoteCopy.ok, true, JSON.stringify(remoteCopy.errors))
    assert.ok(await wait_for(() => handleA.manager.clipboard.text('CLIPBOARD') === 'copy from B'), 'A received B clipboard')
    assert.equal(handleA.manager.clipboard.x_clipboard.local('CLIPBOARD').text, 'copy from B')

    const moved = await control_request({
      path: controlB, request: { id: 5, op: 'move', window: WINDOW, to: 'tablet' },
    })
    assert.equal(moved.ok, true, moved.error)
    assert.equal(moved.from, 'desktop-a')
    assert.equal(moved.to, 'tablet')
    assert.ok(await wait_for(() => handleB.manager.proxy.get(WINDOW)?.peer === 'tablet'), 'proxy reopened from tablet')
    assert.ok(await wait_for(() => !sessionA.peer.subscriptions.has(WINDOW)), 'source unsubscribed the old view')
    const listB = await control_request({ path: controlB, request: { id: 6, op: 'list' } })
    assert.equal(listB.ok, true)
    assert.deepEqual(listB.views, [{ window: WINDOW, peer: 'tablet' }])
    assert.equal(displayB.state.destroyed.some((entry) => entry.window === proxyXid), true, 'old proxy window destroyed')
    assert.ok(displayB.state.created.filter((entry) => entry.role === 'proxy' && entry.window !== proxyXid).length >= 1,
      'new proxy window created')
    assert.ok(await wait_for(() => managerC.session_for('laptop')?.peer.subscriptions.has(WINDOW)))

    await handleB.close()
    await handleA.close()
    await managerC.stop()
    assert.equal(handleA.manager.stopped, true)
    assert.equal(handleB.manager.stopped, true)
    assert.equal(managerC.stopped, true)
    assert.equal(connA.source.closed, true)
    assert.equal(connB.proxy.closed, true)
  } finally {
    for (const handle of services) await handle.close().catch(() => {})
    for (const manager of managers) await manager.stop().catch(() => {})
    for (const root of roots) await remove(root, { recursive: true }).catch(() => {})
  }
})
