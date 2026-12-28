// mesh-x-source — window metadata extraction through x-windows and the
// DAMAGE/GetImage frame path through source-x, over an injectable X server.

import { test, assert } from 'test:runner'
import { concat, u16, u32, i16, parse_event } from 'rt:x11/wire.js'
import { create_window_reader } from '../src/mesh/x-windows.js'
import { create_source, create_x_source } from '../src/mesh/source.js'

const ROOT = 0x7b
const CLIENT_LIST = 0x400001
const POPUP = 0x400002
const UNMAPPED = 0x400003
const EXTRA = 0x400004
const DAMAGE_MAJOR = 130
const DAMAGE_FIRST_EVENT = 80
const GET_IMAGE = 73
const QUERY_EXTENSION = 98
const INTERN_ATOM = 16
const GET_PROPERTY = 20
const CHANGE_PROPERTY = 18
const GET_GEOMETRY = 14
const GET_WINDOW_ATTRIBUTES = 3
const QUERY_TREE = 15
const CHANGE_ATTRIBUTES = 2

const read_u32 = (bytes, offset) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, true)
const read_u16 = (bytes, offset) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(offset, true)

const u32_property = (values) => {
  const out = new Uint8Array(values.length * 4)
  values.forEach((value, index) => new DataView(out.buffer).setUint32(index * 4, value >>> 0, true))
  return out
}

const make_fake_x = ({ with_intern_atoms = true, fail_opcode = null } = {}) => {
  const atoms = new Map()
  const names = new Map()
  let next_atom = 0x100
  const atom_of = (name) => {
    if (atoms.has(name)) return atoms.get(name)
    const id = next_atom++
    atoms.set(name, id)
    names.set(id, name)
    return id
  }
  const properties = new Map()
  const attrs = new Map()
  const geometry = new Map()
  const tree = new Map()
  const damages = new Map()
  const sent = []
  const roundtrips = []
  const changed = []
  const pumped = []

  const property_of = (window) => {
    if (!properties.has(window)) properties.set(window, new Map())
    return properties.get(window)
  }

  const set_bytes = (window, name, type, format, data) => {
    const type_atom = typeof type === 'number' ? type : atom_of(type)
    const padded = new Uint8Array(data.length + ((4 - (data.length & 3)) & 3))
    padded.set(data)
    property_of(window).set(atom_of(name), { type: type_atom, format, data })
    return padded
  }

  const set_u32 = (window, name, type, values) => set_bytes(window, name, type, 32, u32_property(values))
  const set_text = (window, name, type, text) => set_bytes(window, name, type, 8, new TextEncoder().encode(text))

  const reply = (data, fields) => {
    const bytes = new Uint8Array(fields)
    bytes[0] = 1
    bytes[1] = data
    return bytes
  }

  const property_reply = (window, property_atom, type_atom, offset, length) => {
    const record = property_of(window).get(property_atom)
    if (record === undefined || (type_atom !== 0 && record.type !== type_atom)) {
      return reply(0, 32)
    }
    const unit = record.format === 32 ? 4 : record.format === 16 ? 2 : 1
    const start = offset * 4
    const available = Math.max(0, record.data.length - start)
    const wanted = Math.min(available, length * 4)
    const count = Math.floor(wanted / unit)
    const data = record.data.subarray(start, start + count * unit)
    const bytes = reply(record.format, 32 + data.length + ((4 - (data.length & 3)) & 3))
    bytes.set(u32(record.type), 8)
    bytes.set(u32(record.data.length - (start + data.length)), 12)
    bytes.set(u32(count), 16)
    bytes.set(data, 32)
    return bytes
  }

  const roundtrip = async (packet) => {
    roundtrips.push(packet)
    const opcode = packet[0]
    const data = packet[1]
    if (fail_opcode === opcode) throw new Error(`fake X failure opcode ${opcode}`)
    if (opcode === QUERY_EXTENSION) {
      const length = read_u16(packet, 4)
      const name = new TextDecoder().decode(packet.subarray(8, 8 + length))
      const bytes = reply(0, 32)
      if (name === 'DAMAGE') {
        bytes[8] = 1
        bytes[9] = DAMAGE_MAJOR
        bytes[10] = DAMAGE_FIRST_EVENT
        bytes[11] = 0
      }
      return bytes
    }
    if (opcode === DAMAGE_MAJOR && data === 0) {
      const bytes = reply(0, 32)
      bytes.set(u32(1), 8)
      bytes.set(u32(1), 12)
      return bytes
    }
    if (opcode === INTERN_ATOM) {
      const length = read_u16(packet, 4)
      const name = new TextDecoder().decode(packet.subarray(8, 8 + length))
      const bytes = reply(0, 32)
      bytes.set(u32(atom_of(name)), 8)
      return bytes
    }
    if (opcode === GET_WINDOW_ATTRIBUTES) {
      const window = read_u32(packet, 4)
      const state = attrs.get(window)
      if (state === undefined) return reply(0, 32)
      const bytes = reply(state.backing_store ?? 0, 44)
      bytes.set(u32(0x21), 8)
      bytes.set(u16(1), 12)
      bytes[26] = state.map_state ?? 2
      bytes[27] = state.override_redirect === true ? 1 : 0
      return bytes
    }
    if (opcode === GET_GEOMETRY) {
      const window = read_u32(packet, 4)
      const box = geometry.get(window)
      if (box === undefined) return reply(0, 32)
      const bytes = reply(box.depth ?? 24, 32)
      bytes.set(u32(ROOT), 8)
      bytes.set(i16(box.x ?? 0), 12)
      bytes.set(i16(box.y ?? 0), 14)
      bytes.set(u16(box.width ?? 1), 16)
      bytes.set(u16(box.height ?? 1), 18)
      bytes.set(u16(box.border ?? 0), 20)
      return bytes
    }
    if (opcode === GET_PROPERTY) {
      return property_reply(
        read_u32(packet, 4), read_u32(packet, 8), read_u32(packet, 12), read_u32(packet, 16), read_u32(packet, 20),
      )
    }
    if (opcode === QUERY_TREE) {
      const window = read_u32(packet, 4)
      const children = window === ROOT ? tree.get(window) ?? [] : []
      const bytes = reply(0, 32 + children.length * 4)
      bytes.set(u32(ROOT), 8)
      bytes.set(u32(window === ROOT ? 0 : ROOT), 12)
      bytes.set(u16(children.length), 16)
      children.forEach((child, index) => bytes.set(u32(child), 32 + index * 4))
      return bytes
    }
    if (opcode === GET_IMAGE) {
      const x = new DataView(packet.buffer, packet.byteOffset, packet.byteLength).getInt16(8, true)
      const y = new DataView(packet.buffer, packet.byteOffset, packet.byteLength).getInt16(10, true)
      const width = read_u16(packet, 12)
      const height = read_u16(packet, 14)
      const bytes = reply(24, 32 + width * height * 4)
      bytes.set(u32(0x21), 8)
      for (let row = 0; row < height; row++) {
        for (let column = 0; column < width; column++) {
          const at = 32 + (row * width + column) * 4
          bytes[at] = x + column
          bytes[at + 1] = y + row
          bytes[at + 2] = 7
          bytes[at + 3] = 0
        }
      }
      return bytes
    }
    return reply(0, 32)
  }

  const connection = {
    root: ROOT,
    id_base: 0x400000,
    id_mask: 0x1fffff,
    depth: 24,
    image_byte_order: 0,
    sent,
    roundtrips,
    changed,
    pumped,
    damages,
    atoms,
    atom: atom_of,
    async intern_atoms(list) {
      const out = {}
      for (const name of list) out[name] = atom_of(name)
      return out
    },
    async send(packet) {
      sent.push(packet)
      if (packet[0] === CHANGE_ATTRIBUTES) return null
      if (packet[0] === CHANGE_PROPERTY) {
        const window = read_u32(packet, 4)
        const property = read_u32(packet, 8)
        const type = read_u32(packet, 12)
        const format = packet[16]
        const count = read_u32(packet, 20)
        const unit = format === 32 ? 4 : format === 16 ? 2 : 1
        const data = packet.subarray(24, 24 + count * unit)
        property_of(window).set(property, { type, format, data })
        changed.push({ window, property, name: names.get(property) ?? null, format, values: format === 32 ? [...data].reduce((all, byte, index) => {
          if (index % 4 === 0) all.push(read_u32(data, index))
          return all
        }, []) : [] })
      }
      if (packet[0] === DAMAGE_MAJOR) {
        if (packet[1] === 1) {
          const damage = read_u32(packet, 4)
          damages.set(damage, { damage, drawable: read_u32(packet, 8), level: packet[12] })
        }
        if (packet[1] === 2) damages.delete(read_u32(packet, 4))
      }
      return packet.length
    },
    async roundtrip(packet) {
      return roundtrip(packet)
    },
    async pump() {
      return pumped.splice(0)
    },
    set_bytes,
    set_u32,
    set_text,
    add_window(window, options = {}) {
      attrs.set(window, {
        map_state: options.map_state ?? 2,
        override_redirect: options.override_redirect === true,
      })
      geometry.set(window, {
        x: options.x ?? 0, y: options.y ?? 0,
        width: options.width ?? 10, height: options.height ?? 10,
        border: options.border ?? 0, depth: 24,
      })
    },
    set_children(children) {
      tree.set(ROOT, children)
    },
  }
  if (!with_intern_atoms) delete connection.intern_atoms
  return connection
}

const setup_window_meta = (connection) => {
  connection.set_children([CLIENT_LIST, POPUP, UNMAPPED, EXTRA])
  connection.set_u32(ROOT, '_NET_CLIENT_LIST', 'WINDOW', [CLIENT_LIST, POPUP, UNMAPPED])

  connection.add_window(CLIENT_LIST, { x: 10, y: 20, width: 100, height: 80 })
  connection.set_text(CLIENT_LIST, '_NET_WM_NAME', 'UTF8_STRING', 'Terminal')
  connection.set_bytes(CLIENT_LIST, 'WM_CLASS', 'STRING', 8, new TextEncoder().encode('xterm\0XTerm\0'))
  connection.set_u32(CLIENT_LIST, '_NET_WM_WINDOW_TYPE', 'ATOM', [connection.atom('_NET_WM_WINDOW_TYPE_NORMAL')])
  connection.set_u32(CLIENT_LIST, 'WM_NORMAL_HINTS', 'WM_SIZE_HINTS', [
    (1 << 4) | (1 << 5), 0, 0, 0, 0, 40, 30, 800, 600, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  ])

  connection.add_window(POPUP, { x: 30, y: 40, width: 60, height: 30, override_redirect: true })
  connection.set_text(POPUP, 'WM_NAME', 'STRING', 'Menu')
  connection.set_u32(POPUP, '_NET_WM_WINDOW_TYPE', 'ATOM', [connection.atom('_NET_WM_WINDOW_TYPE_MENU')])
  connection.set_u32(POPUP, 'WM_TRANSIENT_FOR', 'WINDOW', [CLIENT_LIST])

  connection.add_window(UNMAPPED, { map_state: 0, width: 5, height: 5 })

  connection.add_window(EXTRA, { x: 1, y: 2, width: 7, height: 8 })
  connection.set_text(EXTRA, 'WM_NAME', 'STRING', 'Extra')
}



await test('window reader lists top levels with title, class, type, hints and transient parent', async () => {
  const connection = make_fake_x()
  setup_window_meta(connection)
  const reader = create_window_reader({ connection, host: 'desktop-a', display: ':1' })
  const windows = await reader.list()
  assert.deepEqual(windows.map((item) => item.window), [
    'desktop-a/1/0x400001', 'desktop-a/1/0x400002', 'desktop-a/1/0x400004',
  ])
  const normal = windows[0]
  assert.equal(normal.title, 'Terminal')
  assert.deepEqual(normal.class, ['xterm', 'XTerm'])
  assert.deepEqual(normal.geometry, { x: 10, y: 20, width: 100, height: 80, border: 0 })
  assert.equal(normal.override_redirect, false)
  assert.equal(normal.wm_type, 'normal')
  assert.equal(normal.transient_for, null)
  assert.deepEqual(normal.size_hints, { min_w: 40, min_h: 30, max_w: 800, max_h: 600 })

  const popup = windows[1]
  assert.equal(popup.title, 'Menu')
  assert.equal(popup.override_redirect, true)
  assert.equal(popup.wm_type, 'menu')
  assert.equal(popup.transient_for, 'desktop-a/1/0x400001')
  assert.equal(popup.parent, 'desktop-a/1/0x400001')

  const extra = windows[2]
  assert.equal(extra.title, 'Extra')
  assert.equal(extra.wm_type, 'normal')

  const only_normal = create_window_reader({
    connection, host: 'desktop-a', display: ':1', include_override_redirect: false,
  })
  const filtered = await only_normal.list()
  assert.equal(filtered.some((item) => item.override_redirect), false)

  assert.equal(reader.xid_of('desktop-a/1/0x400001'), CLIENT_LIST)
  assert.equal(reader.xid_of('desktop-b/1/0x400001'), null)
  assert.equal(await reader.meta('desktop-b/1/0x400001'), null)
  assert.equal((await reader.meta('desktop-a/1/0x400004')).title, 'Extra')
})

await test('window reader falls back to InternAtom round trips and reports unreadable windows as null', async () => {
  const connection = make_fake_x({ with_intern_atoms: false })
  setup_window_meta(connection)
  const reader = create_window_reader({ connection, host: 'desktop-a', display: ':1' })
  const windows = await reader.list()
  assert.equal(windows.length, 3)
  assert.equal(connection.roundtrips.some((packet) => packet[0] === INTERN_ATOM), true)

  const failing = make_fake_x({ with_intern_atoms: false, fail_opcode: GET_WINDOW_ATTRIBUTES })
  failing.set_text(EXTRA, 'WM_NAME', 'STRING', 'x')
  const broken = create_window_reader({ connection: failing, host: 'desktop-a', display: ':1' })
  const listed = await broken.list()
  assert.deepEqual(listed, [])
  assert.equal(await broken.meta('desktop-a/1/0x400004'), null)
})

await test('x source subscribes with a guard, captures damage frames and reports errors as values', async () => {
  const connection = make_fake_x()
  setup_window_meta(connection)
  const source = create_source({ connection, host: 'desktop-a', display: ':1' })
  assert.equal(source.direct_scanout_guard, true)
  assert.ok(!(source.x_source instanceof Error))
  const windows = await source.list_windows()
  assert.equal(windows.length, 3)
  assert.equal(await source.can_subscribe('desktop-a/1/0x400001'), true)
  assert.equal(await source.can_subscribe('desktop-a/1/0x999999'), false)

  const frames = []
  const subscribed = await source.subscribe({
    window: 'desktop-a/1/0x400001',
    peer: 'laptop',
    send_frame: (frame) => { frames.push(frame); return { ok: true, sent: true } },
  })
  assert.ok(subscribed.ok, JSON.stringify(subscribed.errors))
  assert.equal(subscribed.meta.title, 'Terminal')
  assert.equal(subscribed.frame.metadata.full, true)
  assert.deepEqual(subscribed.frame.metadata.rects, [{ x: 0, y: 0, w: 100, h: 80 }])
  assert.equal(subscribed.frame.payload.length, 100 * 80 * 4)
  assert.equal(subscribed.frame.payload[0], 0, 'captured x byte')
  assert.equal(subscribed.frame.payload[1], 0, 'captured y byte')
  assert.equal(subscribed.frame.payload[2], 7, 'captured blue byte')
  assert.equal(subscribed.frame.payload[3], 0xff, 'alpha normalized for depth 24')
  assert.equal(subscribed.direct_scanout_guard, true)
  const bypass = connection.changed.find((entry) => entry.name === '_NET_WM_BYPASS_COMPOSITOR')
  assert.ok(bypass !== undefined, 'the direct-scanout guard property was written')
  assert.deepEqual(bypass.values, [1])
  assert.equal(connection.damages.size, 1)
  const damage_id = [...connection.damages.keys()][0]
  assert.equal(source.is_subscribed('desktop-a/1/0x400001', 'laptop'), true)

  const damage_packet = new Uint8Array(32)
  damage_packet[0] = DAMAGE_FIRST_EVENT
  damage_packet[1] = 2
  damage_packet.set(u32(CLIENT_LIST), 4)
  damage_packet.set(u32(damage_id), 8)
  damage_packet.set(i16(5), 16)
  damage_packet.set(i16(6), 18)
  damage_packet.set(u16(4), 20)
  damage_packet.set(u16(3), 22)
  const parsed = parse_event(damage_packet, { damage_first_event: DAMAGE_FIRST_EVENT })
  assert.equal(parsed.kind, 'damage')
  assert.deepEqual(parsed.rect, { x: 5, y: 6, w: 4, h: 3 })
  connection.pumped.push(damage_packet)
  const pumped = await source.pump({})
  assert.ok(pumped.ok, JSON.stringify(pumped.errors))
  assert.equal(pumped.frames.length, 1)
  assert.equal(pumped.frames[0].metadata.full, false)
  assert.equal(pumped.frames[0].metadata.serial, 2)
  assert.deepEqual(pumped.frames[0].metadata.rects, [{ x: 5, y: 6, w: 4, h: 3 }])
  assert.equal(pumped.frames[0].payload.length, 4 * 3 * 4)
  assert.equal(pumped.frames[0].payload[0], 5)
  assert.equal(pumped.frames[0].payload[1], 6)
  assert.equal(frames.length, 1)
  assert.equal(connection.sent.some((packet) => packet[0] === DAMAGE_MAJOR && packet[1] === 3), true, 'subtract after capture')

  const events = []
  source.on('window', (event) => events.push(event))
  const unmap_packet = new Uint8Array(32)
  unmap_packet[0] = 18
  unmap_packet.set(u32(ROOT), 4)
  unmap_packet.set(u32(CLIENT_LIST), 8)
  connection.pumped.push(unmap_packet)
  await source.pump({})
  assert.deepEqual(events.map((event) => event.action), ['remove'])
  assert.equal(connection.damages.size, 0, 'damage is destroyed with the window')

  await source.unsubscribe({ window: 'desktop-a/1/0x400001', peer: 'laptop' })
  assert.equal(source.is_subscribed('desktop-a/1/0x400001'), false)
})

await test('x source subscribe fails cleanly when capture fails and skips the guard when disabled', async () => {
  const connection = make_fake_x()
  setup_window_meta(connection)
  const source = create_x_source({ connection, host: 'desktop-a', display: ':1' })
  const original = connection.roundtrip
  connection.roundtrip = async (packet) => (packet[0] === GET_IMAGE ? null : original(packet))
  const failed = await source.subscribe({ window: 'desktop-a/1/0x400001', peer: 'laptop' })
  assert.equal(failed.ok, false)
  assert.equal(source.records().length, 0)
  assert.equal(connection.damages.size, 0, 'no damage object outlives a failed subscribe')

  const unguarded = make_fake_x()
  setup_window_meta(unguarded)
  const source_plain = create_source({ connection: unguarded, host: 'desktop-a', display: ':1', guard_direct_scanout: false })
  assert.equal(source_plain.direct_scanout_guard, false)
  const result = await source_plain.subscribe({ window: 'desktop-a/1/0x400001', peer: 'laptop' })
  assert.ok(result.ok)
  assert.equal(unguarded.changed.some((entry) => entry.name === '_NET_WM_BYPASS_COMPOSITOR'), false)
})

await test('x source emits a window add when the root client list changes', async () => {
  const connection = make_fake_x()
  setup_window_meta(connection)
  const source = create_x_source({ connection, host: 'desktop-a', display: ':1' })
  await source.list_windows()
  const events = []
  source.on('window', (event) => events.push(event))
  connection.add_window(0x400010, { x: 0, y: 0, width: 20, height: 10 })
  connection.set_text(0x400010, 'WM_NAME', 'STRING', 'New')
  connection.set_u32(ROOT, '_NET_CLIENT_LIST', 'WINDOW', [CLIENT_LIST, POPUP, UNMAPPED, 0x400010])
  connection.set_children([CLIENT_LIST, POPUP, UNMAPPED, EXTRA, 0x400010])
  const property_event = new Uint8Array(32)
  property_event[0] = 28
  property_event.set(u32(ROOT), 4)
  connection.pumped.push(property_event)
  await source.pump({})
  assert.ok(events.some((event) => event.action === 'add' && event.window === 'desktop-a/1/0x400010'))
  assert.equal(events.some((event) => event.action === 'remove' && event.window.startsWith('desktop-a/1/0x7b')), false)
})
