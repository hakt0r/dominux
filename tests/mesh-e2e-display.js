import {
  CHANGE_ATTRIBUTES,
  CHANGE_PROPERTY,
  concat,
  CONFIGURE_WINDOW,
  CONVERT_SELECTION,
  CREATE_WINDOW,
  DAMAGE_FIRST_EVENT,
  DAMAGE_MAJOR,
  decoder,
  DELETE_PROPERTY,
  DESTROY_WINDOW,
  encoder,
  error_reply,
  fake_shim,
  GET_GEOMETRY,
  GET_IMAGE,
  GET_INPUT_FOCUS,
  GET_KEYBOARD_MAPPING,
  GET_PROPERTY,
  GET_SELECTION_OWNER,
  GET_WINDOW_ATTRIBUTES,
  GRAB_POINTER,
  i16_at,
  i32_at,
  INTERN_ATOM,
  MAP_WINDOW,
  peer_config,
  PUT_IMAGE,
  QUERY_EXTENSION,
  QUERY_TREE,
  reply,
  ROOT,
  SEND_EVENT,
  SET_SELECTION_OWNER,
  sleep,
  SOURCE_XID,
  temp_root,
  TOKEN,
  u16_at,
  u32_at,
  u32_bytes,
  UNGRAB_POINTER,
  wait_for,
  WINDOW,
  WINDOW_META,
  XI_MAJOR,
  XTEST_MAJOR,
} from './mesh-e2e-helpers.js'
import { create_roundtrip, create_send } from './mesh-e2e-protocol.js'

export const create_fake_display = ({ host, display }) => {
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

  const roundtrip = create_roundtrip({ state, atom_of, property_reply, keymap_reply, devices_reply })
  const send = create_send({ state, add_window, property_map })

  const connection = (role, options = {}) => {
    const index = state.connections.length
    const waiters = new Set()
    const wake = () => {
      for (const finish of [...waiters]) finish('ready')
    }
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
      wait_event(signal) {
        if (signal?.aborted === true) return Promise.resolve('aborted')
        if (conn.pumped.length > 0) return Promise.resolve('ready')
        return new Promise((resolve) => {
          const finish = (reason) => {
            waiters.delete(finish)
            signal?.removeEventListener?.('abort', on_abort)
            resolve(reason)
          }
          const on_abort = () => finish('aborted')
          waiters.add(finish)
          signal?.addEventListener?.('abort', on_abort, { once: true })
        })
      },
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
        wake()
        return null
      },
      wake,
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
      conn.wake()
    },
    atom_id(name) {
      return state.atoms.get(name) ?? 0
    },
  }
}
