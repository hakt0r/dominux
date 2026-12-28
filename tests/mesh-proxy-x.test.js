// mesh-proxy-x — real proxy window backend: window creation, titles/classes,
// override-redirect popup placement, updates, PutImage frames and teardown.

import { assert, test } from 'test:runner'
import { u16_at, u32_at } from 'rt:x11/wire.js'
import { create_proxy } from '../src/mesh/proxy.js'
import { create_x_proxy_backend, PROXY_EVENT_MASK } from '../src/mesh/proxy-x.js'

const ROOT = 0x7b
const NORMAL = 'desktop-a/1/0x400001'
const POPUP = 'desktop-a/1/0x400002'
const CREATE_WINDOW = 1
const DESTROY_WINDOW = 4
const MAP_WINDOW = 8
const CONFIGURE_WINDOW = 12
const CHANGE_PROPERTY = 18
const CREATE_GC = 55
const FREE_GC = 60
const PUT_IMAGE = 72
const GET_INPUT_FOCUS = 43

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const i16_at = (bytes, offset) => view(bytes).getInt16(offset, true)
const decoder = new TextDecoder()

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
    mappings,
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

const fake_connection = ({ shim = fake_shim() } = {}) => {
  const atoms = new Map()
  const sent = []
  const roundtrips = []
  let next_atom = 0x100
  const connection = {
    root: ROOT,
    id_base: 0x400000,
    id_mask: 0x1fffff,
    depth: 24,
    max_request: 65535,
    shim,
    sent,
    roundtrips,
    atoms,
    fail_send: null,
    fail_intern: null,
    atom_of(name) {
      if (!atoms.has(name)) atoms.set(name, next_atom++)
      return atoms.get(name)
    },
    async intern_atoms(names) {
      if (connection.fail_intern !== null) throw connection.fail_intern
      const out = {}
      for (const name of names) out[name] = connection.atom_of(name)
      return out
    },
    async send(packet) {
      if (connection.fail_send !== null) throw connection.fail_send
      sent.push(packet)
      return packet.length
    },
    async roundtrip(packet) {
      roundtrips.push(packet)
      const reply = new Uint8Array(32)
      reply[0] = 1
      return reply
    },
    packets(opcode) {
      return sent.filter((packet) => packet[0] === opcode)
    },
    properties() {
      return sent.filter((packet) => packet[0] === CHANGE_PROPERTY).map((packet) => {
        const format = packet[16]
        const count = u32_at(packet, 20)
        const unit = format === 32 ? 4 : format === 16 ? 2 : 1
        const data = packet.subarray(24, 24 + count * unit)
        return {
          window: u32_at(packet, 4),
          property: u32_at(packet, 8),
          type: u32_at(packet, 12),
          format,
          data,
          u32s: format === 32 ? Array.from({ length: count }, (_, index) => u32_at(data, index * 4)) : [],
        }
      })
    },
  }
  return connection
}

const meta_of = (window = NORMAL, extra = {}) => ({
  window,
  title: 'Terminal',
  class: ['xterm', 'XTerm'],
  geometry: { x: 10, y: 20, width: 100, height: 80, border: 0 },
  override_redirect: false,
  transient_for: null,
  wm_type: 'normal',
  size_hints: { min_w: 40, min_h: 30, max_w: 800, max_h: 600 },
  parent: null,
  ...extra,
})

const frame_of = (window, width, height, payload, extra = {}) => ({
  window,
  serial: 1,
  width,
  height,
  format: 'bgra8888',
  full: true,
  rects: [{ x: 0, y: 0, w: width, h: height }],
  payload: Uint8Array.from(payload),
  ...extra,
})

await test('opening a normal proxy creates a mapped window with properties and a presenter', async () => {
  const connection = fake_connection()
  const backend = create_x_proxy_backend({ connection, id_start: 0x1000, depth: 24 })
  const opened = await backend.open({ window: NORMAL, meta: meta_of(), peer: 'laptop' })
  assert.equal(opened.ok, true)
  assert.equal(opened.xid, 0x401000)
  assert.equal(opened.parent, ROOT)
  assert.equal(opened.width, 100)
  assert.equal(opened.height, 80)
  assert.equal(opened.override_redirect, false)
  assert.equal(backend.local_xid(NORMAL), 0x401000)

  const [create] = connection.packets(CREATE_WINDOW)
  assert.equal(u32_at(create, 4), 0x401000)
  assert.equal(u32_at(create, 8), ROOT)
  assert.equal(i16_at(create, 12), 10)
  assert.equal(i16_at(create, 14), 20)
  assert.equal(u16_at(create, 16), 100)
  assert.equal(u16_at(create, 18), 80)
  const mask = u32_at(create, 28)
  assert.equal((mask & 0x200) !== 0, true, 'override-redirect attribute is present')
  assert.equal((mask & 0x800) !== 0, true, 'event mask is selected')
  assert.equal(u32_at(create, 32), 0, 'background pixel')
  assert.equal(u32_at(create, 36), 0, 'not override-redirect')
  assert.equal(u32_at(create, 40), PROXY_EVENT_MASK, 'input events are captured')

  const properties = connection.properties()
  const title = properties.find((entry) =>
    entry.window === 0x401000 &&
    entry.property === connection.atom_of('_NET_WM_NAME')
  )
  assert.equal(decoder.decode(title.data), 'Terminal')
  assert.equal(title.type, connection.atom_of('UTF8_STRING'))
  const wm_name = properties.find((entry) => entry.property === connection.atom_of('WM_NAME'))
  assert.equal(decoder.decode(wm_name.data), 'Terminal')
  assert.equal(wm_name.type, connection.atom_of('STRING'))
  const klass = properties.find((entry) => entry.property === connection.atom_of('WM_CLASS'))
  assert.deepEqual([...klass.data], [...new TextEncoder().encode('xterm\0XTerm\0')])
  const type = properties.find((entry) => entry.property === connection.atom_of('_NET_WM_WINDOW_TYPE'))
  assert.deepEqual(type.u32s, [connection.atom_of('_NET_WM_WINDOW_TYPE_NORMAL')])
  const hints = properties.find((entry) => entry.property === connection.atom_of('WM_NORMAL_HINTS'))
  assert.equal(hints.u32s.length, 18)
  assert.equal(hints.u32s[5], 40)
  assert.equal(hints.u32s[7], 800)

  const [gc] = connection.packets(CREATE_GC)
  assert.equal(u32_at(gc, 4), 0x401001)
  assert.equal(u32_at(gc, 8), ROOT)
  const [mapped] = connection.packets(MAP_WINDOW)
  assert.equal(u32_at(mapped, 4), 0x401000)
  assert.equal(
    await backend.open({ window: NORMAL, meta: meta_of() }) instanceof Error,
    true,
    'duplicate opens are rejected',
  )
})

await test('override-redirect popups parent to the proxy parent and use relative placement', async () => {
  const connection = fake_connection()
  const backend = create_x_proxy_backend({ connection, id_start: 0x1000, depth: 24 })
  const normal = await backend.open({ window: NORMAL, meta: meta_of() })
  assert.ok(normal.ok)
  const popup_meta = meta_of(POPUP, {
    title: 'Menu',
    class: ['menu', 'Menu'],
    geometry: { x: 30, y: 40, width: 60, height: 30, border: 0 },
    override_redirect: true,
    transient_for: NORMAL,
    parent: NORMAL,
    wm_type: 'menu',
  })
  const popup = await backend.open({ window: POPUP, meta: popup_meta, peer: 'laptop' })
  assert.equal(popup.ok, true)
  assert.equal(popup.xid, 0x401002)
  assert.equal(popup.parent, 0x401000)
  assert.equal(popup.override_redirect, true)
  const creates = connection.packets(CREATE_WINDOW)
  const create = creates.at(-1)
  assert.equal(u32_at(create, 4), 0x401002)
  assert.equal(u32_at(create, 8), 0x401000, 'the popup is a child of its parent proxy')
  assert.equal(i16_at(create, 12), 20, 'x is relative to the parent proxy')
  assert.equal(i16_at(create, 14), 20, 'y is relative to the parent proxy')
  assert.equal(u32_at(create, 36), 1, 'override-redirect is set')
  const properties = connection.properties()
  const transient = properties.find((entry) =>
    entry.window === 0x401002 &&
    entry.property === connection.atom_of('WM_TRANSIENT_FOR')
  )
  assert.deepEqual(transient.u32s, [0x401000])
  const type = properties.find((entry) =>
    entry.window === 0x401002 &&
    entry.property === connection.atom_of('_NET_WM_WINDOW_TYPE')
  )
  assert.deepEqual(type.u32s, [connection.atom_of('_NET_WM_WINDOW_TYPE_MENU')])

  const moved = await backend.update({
    meta: meta_of(POPUP, {
      title: 'Menu',
      class: ['menu', 'Menu'],
      geometry: { x: 35, y: 45, width: 60, height: 30, border: 0 },
      override_redirect: true,
      transient_for: NORMAL,
      parent: NORMAL,
      wm_type: 'menu',
    }),
  })
  assert.equal(moved.ok, true)
  const [config] = connection.packets(CONFIGURE_WINDOW)
  assert.equal(u16_at(config, 8), 1 | 2, 'x and y')
  assert.equal(view(config).getInt32(12, true), 25)
  assert.equal(view(config).getInt32(16, true), 25)
})

await test('updates mirror title and size changes, and present paints through the surface', async () => {
  const connection = fake_connection()
  const backend = create_x_proxy_backend({ connection, id_start: 0x1000, depth: 24 })
  await backend.open({ window: NORMAL, meta: meta_of() })
  const updated = await backend.update({
    meta: meta_of(NORMAL, {
      title: 'Renamed',
      geometry: { x: 10, y: 20, width: 120, height: 90, border: 0 },
    }),
  })
  assert.equal(updated.ok, true)
  const title = connection.properties().filter((entry) => entry.property === connection.atom_of('_NET_WM_NAME')).at(-1)
  assert.equal(decoder.decode(title.data), 'Renamed')
  const [config] = connection.packets(CONFIGURE_WINDOW)
  assert.equal(u16_at(config, 8), 4 | 8, 'width and height')
  assert.equal(u32_at(config, 12), 120)
  assert.equal(u32_at(config, 16), 90)

  const pixels = Array.from({ length: 4 * 2 * 4 }, (_, index) => (index * 3) & 0xff)
  const shown = await backend.present(frame_of(NORMAL, 4, 2, pixels))
  assert.equal(shown.ok, true)
  assert.equal(shown.ack, true)
  assert.equal(shown.transport, 'putimage')
  const [image] = connection.packets(PUT_IMAGE)
  assert.equal(u32_at(image, 4), 0x401000)
  assert.equal(u16_at(image, 12), 4)
  assert.equal(u16_at(image, 14), 2)
  assert.deepEqual([...image.subarray(24)], pixels)
  assert.equal(connection.roundtrips.at(-1)[0], GET_INPUT_FOCUS)

  const partial = await backend.present(frame_of(NORMAL, 4, 2, [9, 8, 7, 0xff], {
    full: false,
    serial: 2,
    rects: [{ x: 2, y: 1, w: 1, h: 1 }],
  }))
  assert.equal(partial.ok, true)
  const images = connection.packets(PUT_IMAGE)
  const bytes = images.at(-1).subarray(24)
  const offset = (1 * 4 + 2) * 4
  assert.deepEqual([...bytes.slice(offset, offset + 4)], [9, 8, 7, 0xff])
})

await test('closing destroys child windows, frees presenters and handles errors as values', async () => {
  const connection = fake_connection()
  const backend = create_x_proxy_backend({ connection, id_start: 0x1000, depth: 24 })
  await backend.open({ window: NORMAL, meta: meta_of() })
  await backend.open({
    window: POPUP,
    meta: meta_of(POPUP, {
      parent: NORMAL,
      override_redirect: true,
      geometry: { x: 30, y: 40, width: 60, height: 30, border: 0 },
    }),
  })
  const closed = await backend.close({ window: NORMAL })
  assert.equal(closed.ok, true)
  assert.equal(closed.closed, true)
  const destroyed = connection.packets(DESTROY_WINDOW).map((packet) => u32_at(packet, 4)).sort()
  assert.deepEqual(destroyed, [0x401000, 0x401002].sort())
  const freed = connection.packets(FREE_GC).map((packet) => u32_at(packet, 4)).sort()
  assert.deepEqual(freed, [0x401001, 0x401003].sort())
  assert.equal(connection.shim.mappings.size, 0)
  assert.deepEqual(backend.proxies(), [])
  assert.deepEqual(await backend.close({ window: NORMAL }), { ok: true, window: NORMAL, closed: false })
  assert.ok(
    (await backend.present({ window: NORMAL, width: 1, height: 1, rects: [], payload: new Uint8Array(0) })) instanceof
      Error,
  )

  const invalid = create_x_proxy_backend({})
  assert.ok(invalid instanceof Error)
  const failing = fake_connection()
  const failing_backend = create_x_proxy_backend({ connection: failing, id_start: 0x1000 })
  failing.fail_intern = new Error('atoms failed')
  assert.ok((await failing_backend.open({ window: NORMAL, meta: meta_of() })) instanceof Error)
  failing.fail_intern = null
  failing.fail_send = new Error('window failed')
  assert.ok((await failing_backend.open({ window: NORMAL, meta: meta_of() })) instanceof Error)
  failing.fail_send = null
  assert.ok(
    (await failing_backend.open({
      window: NORMAL,
      meta: meta_of(NORMAL, { geometry: { x: 0, y: 0, width: 0, height: 0, border: 0 } }),
    })) instanceof Error,
  )
  assert.ok((await failing_backend.open({ window: NORMAL })) instanceof Error)
  const started = await failing_backend.open({ window: NORMAL, meta: meta_of() })
  assert.ok(started.ok, JSON.stringify(started.errors ?? started.message))
  failing.fail_send = new Error('putimage failed')
  const failed_present = await failing_backend.present(frame_of(NORMAL, 1, 1, [1, 2, 3, 4]))
  assert.ok(failed_present instanceof Error)
  assert.ok(failed_present.message.includes('putimage failed'))
  await failing_backend.destroy()
  assert.equal((await failing_backend.open({ window: NORMAL, meta: meta_of() })) instanceof Error, true)
})

await test('the generic proxy validates metadata and delegates frames to the X backend', async () => {
  const connection = fake_connection()
  const backend = create_x_proxy_backend({ connection, id_start: 0x1000, depth: 24 })
  const proxy = create_proxy({ backend })
  const opened = await proxy.open({ window: NORMAL, meta: meta_of(), peer: 'laptop' })
  assert.equal(opened.ok, true)
  const painted = await proxy.present({
    type: 10,
    metadata: frame_of(NORMAL, 2, 1, [1, 2, 3, 4, 5, 6, 7, 8]),
    payload: Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]),
  })
  assert.equal(painted.ok, true)
  assert.equal(painted.ack, true)
  assert.equal(proxy.get(NORMAL).frames, 1)
  const closed = await proxy.close({ window: NORMAL })
  assert.equal(closed.ok, true)
  assert.equal(connection.packets(DESTROY_WINDOW).length, 1)
})
