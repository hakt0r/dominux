// presenter-transport — the presenter's transport choice and the PutImage
// fallback: no DRI3 negotiation when forced, band splitting under the server's
// request limit, slot mapping, and the GC handed back on close.

import { assert, test } from 'test:runner'
import { load_shim } from '../src/backend/shim.js'
import { close_slots, create_presenter, present_transport } from '../src/x11p/presenter.js'

const QUERY_EXTENSION = 98
const CREATE_GC = 55
const FREE_GC = 60
const FREE_PIXMAP = 54
const PUT_IMAGE = 72
const DRI3_MAJOR = 200
const PRESENT_MAJOR = 201
const SYNC_MAJOR = 202
const SYNC_DESTROY_FENCE = 17
const PAGE = 4096
const ID_BASE = 0x200000
const GC_ID = ID_BASE | 0x0f0000

const the_null = () => null
const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const u32_at = (bytes, offset) => view(bytes).getUint32(offset, true)
const i16_at = (bytes, offset) => view(bytes).getInt16(offset, true)

const extension_name = (packet) => {
  const length = packet[4] | (packet[5] << 8)
  return new TextDecoder().decode(packet.subarray(8, 8 + length))
}

const extension_reply = (present, major) => {
  const reply = new Uint8Array(32)
  reply[0] = 1
  reply[1] = 1
  reply[8] = present ? 1 : 0
  reply[9] = major
  return reply
}

const fake_connection = ({ dri3 = false, present = false, sync = false, max_request = 65535, shim = null } = {}) => {
  const sent = []
  const queries = []
  return {
    root: 0x100,
    id_base: ID_BASE,
    max_request,
    shim,
    sent,
    queries,
    async send(packet) {
      sent.push(packet)
      return packet.length
    },
    async roundtrip(packet) {
      sent.push(packet)
      if (packet[0] === QUERY_EXTENSION) {
        const name = extension_name(packet)
        queries.push(name)
        if (name === 'DRI3') return extension_reply(dri3, DRI3_MAJOR)
        if (name === 'SYNC') return extension_reply(sync, SYNC_MAJOR)
        return extension_reply(present && name === 'Present', PRESENT_MAJOR)
      }
      const reply = new Uint8Array(32)
      reply[0] = 1
      reply[1] = 1
      return reply
    },
  }
}

const fake_shim = (buffers = new Map()) => {
  const mappings = new Map()
  let next = 1
  return {
    mappings,
    async mmap(size, prot, flags, fd, offset) {
      const pointer = next
      next += 1
      mappings.set(pointer, buffers.get(fd) ?? new Uint8Array(size))
      return pointer
    },
    async munmap(pointer) {
      mappings.delete(pointer)
      return 0
    },
    async read_bytes(pointer, length) {
      const entry = mappings.get(pointer)
      if (entry === undefined) throw new Error('read from an unmapped pointer')
      return entry.slice(0, length)
    },
    async close() {
      return 0
    },
  }
}

const fake_surface = ({ fd = 0, width = 0, height = 0, stride = 0, top = 0 } = {}) => {
  const exported = { fd, width, height, stride, top }
  return {
    width,
    height,
    export: async () => exported,
    bind_ring(ring) {
      this.ring = ring
    },
  }
}

const images = (connection) => connection.sent.filter((packet) => packet[0] === PUT_IMAGE)

const pixels_of = (width, height, stride = width * 4) =>
  Uint8Array.from({ length: stride * height }, (_, index) => index & 0xff)

await test('DOMINUX_PRESENT forces and validates the transport', () => {
  assert.equal(present_transport(() => 'putimage'), 'putimage')
  assert.equal(present_transport(() => 'dri3'), 'dri3')
  assert.equal(present_transport(() => 'auto'), 'auto')
  assert.equal(present_transport(() => 'matrix'), 'auto', 'an unknown value falls back to auto')
  assert.equal(present_transport(() => undefined), 'auto', 'an unset value is auto')
})

await test('putimage emits PutImage and never negotiates DRI3', async () => {
  const surface = fake_surface({ fd: 7, width: 4, height: 4, stride: 16 })
  const shim = fake_shim(new Map([[7, pixels_of(4, 4)]]))
  const connection = fake_connection({ shim })
  const presenter = await create_presenter({ connection, window: 0x200001, depth: 24, surface, transport: 'putimage' })
  assert.equal(presenter.transport, 'putimage')
  assert.equal(connection.sent.some((packet) => packet[0] === QUERY_EXTENSION), false, 'no extension query')
  assert.equal(connection.sent.some((packet) => packet[0] === CREATE_GC), true, 'the GC is created')
  assert.equal(await presenter.present(), true)
  assert.equal(images(connection).length, 1)
  assert.equal(shim.mappings.size, 1, 'the export stayed mapped')
  await presenter.close()
  assert.equal(shim.mappings.size, 0, 'close unmaps the export')
})

await test('auto prefers DRI3 when the server advertises it', async () => {
  const surface = fake_surface()
  const connection = fake_connection({ dri3: true, present: true })
  const presenter = await create_presenter({ connection, window: 0x200001, depth: 24, surface, transport: 'auto' })
  assert.equal(presenter.transport, 'dri3')
  assert.equal(connection.queries.includes('DRI3'), true)
  assert.equal(connection.queries.includes('Present'), true)
  assert.equal(images(connection).length, 0, 'DRI3 never uploads with PutImage')
  await presenter.close()
})

await test('auto falls back to putimage when DRI3 is not advertised', async () => {
  const surface = fake_surface({ fd: 7, width: 4, height: 4, stride: 16 })
  const shim = fake_shim(new Map([[7, pixels_of(4, 4)]]))
  const connection = fake_connection({ shim })
  const presenter = await create_presenter({ connection, window: 0x200001, depth: 24, surface, transport: 'auto' })
  assert.equal(presenter.transport, 'putimage')
  assert.equal(connection.queries.includes('DRI3'), true)
  assert.equal(await presenter.present(), true)
  assert.equal(images(connection).length, 1)
  await presenter.close()
})

await test('a tall frame splits into row bands under the request limit', async () => {
  const max_request = 1024
  const width = 64
  const height = 64
  const stride = width * 4
  const surface = fake_surface({ fd: 9, width, height, stride })
  const shim = fake_shim(new Map([[9, pixels_of(width, height)]]))
  const connection = fake_connection({ shim, max_request })
  const presenter = await create_presenter({ connection, window: 0x200001, depth: 24, surface, transport: 'putimage' })
  await presenter.begin()
  assert.equal(await presenter.present(), true)
  const bands = images(connection)
  const limit = max_request * 4
  assert.ok(bands.length > 1, 'the frame is split into bands')
  assert.ok(bands.every((packet) => packet.length <= limit), 'every request stays under the limit')
  assert.equal(u32_at(bands[0], 4), 0x200001, 'the drawable is the window')
  assert.equal(bands[bands.length - 1][0], PUT_IMAGE)
  await presenter.close()
})

await test('a frame wider than the request room splits into columns', async () => {
  const max_request = 32
  const width = 60
  const height = 2
  const stride = width * 4
  const surface = fake_surface({ fd: 11, width, height, stride })
  const shim = fake_shim(new Map([[11, pixels_of(width, height)]]))
  const connection = fake_connection({ shim, max_request })
  const presenter = await create_presenter({ connection, window: 0x200001, depth: 24, surface, transport: 'putimage' })
  await presenter.begin()
  assert.equal(await presenter.present(), true)
  const bands = images(connection)
  const limit = max_request * 4
  assert.ok(bands.every((packet) => packet.length <= limit), 'every request stays under the limit')
  const columns = new Set(bands.map((packet) => i16_at(packet, 16)))
  assert.deepEqual([...columns].sort((a, b) => a - b), [0, 16, 32, 48])
  await presenter.close()
})

await test('the band honours the exported top offset', async () => {
  const width = 8
  const height = 3
  const stride = width * 4
  const surface = fake_surface({ fd: 13, width, height, stride, top: 20 })
  const shim = fake_shim(new Map([[13, pixels_of(width, height)]]))
  const connection = fake_connection({ shim })
  const presenter = await create_presenter({ connection, window: 0x200001, depth: 24, surface, transport: 'putimage' })
  await presenter.begin()
  assert.equal(await presenter.present(), true)
  assert.equal(i16_at(images(connection)[0], 18), 20, 'the band lands at the exported top')
  await presenter.close()
})

await test('close frees the GC and unmaps every slot', async () => {
  const surface = fake_surface({ fd: 17, width: 4, height: 4, stride: 16 })
  const shim = fake_shim(new Map([[17, pixels_of(4, 4)]]))
  const connection = fake_connection({ shim })
  const presenter = await create_presenter({ connection, window: 0x200001, depth: 24, surface, transport: 'putimage' })
  await presenter.begin()
  await presenter.present()
  assert.equal(shim.mappings.size, 1)
  await presenter.close()
  const freed = connection.sent.filter((packet) => packet[0] === FREE_GC)
  assert.equal(freed.length, 1, 'exactly one FreeGC')
  assert.equal(u32_at(freed[0], 4), GC_ID, 'the freed GC is the one we created')
  assert.equal(shim.mappings.size, 0, 'the mapping is gone')
})

await test('closing the DRI3 presenter destroys each fence and releases its pixmap', async () => {
  const sent = []
  const unmapped = []
  const state = {
    shim: {
      munmap: async (pointer, size) => {
        unmapped.push([pointer, size])
        return 0
      },
    },
    sync: SYNC_MAJOR,
    connection: {
      send: async (packet) => {
        sent.push(packet)
        return packet.length
      },
    },
    slots: [{
      index: 0,
      buffer: null,
      pixmap: ID_BASE | 0x0f0010,
      fence: { id: ID_BASE | 0x0f0020, pointer: 0x7000 },
      presented: false,
    }],
  }
  await close_slots(state)
  assert.deepEqual(unmapped, [[0x7000, PAGE]], 'the client fence mapping is unmapped')
  assert.equal(sent.length, 2, 'one FreePixmap and one DestroyFence are sent')
  assert.equal(sent[0][0], FREE_PIXMAP, 'the pixmap is freed')
  assert.equal(u32_at(sent[0], 4), ID_BASE | 0x0f0010, 'the freed pixmap id')
  assert.equal(sent[1][0], SYNC_MAJOR, 'DestroyFence uses the SYNC major')
  assert.equal(sent[1][1], SYNC_DESTROY_FENCE, 'DestroyFence minor opcode')
  assert.equal(u32_at(sent[1], 4), ID_BASE | 0x0f0020, 'the destroyed fence id')
  assert.equal(state.slots[0].pixmap, null, 'the slot releases its pixmap')
  assert.equal(state.slots[0].fence, null, 'the slot releases its fence')
})

await test('the DRI3 presenter negotiates SYNC when the server advertises it', async () => {
  const surface = fake_surface()
  const connection = fake_connection({ dri3: true, present: true, sync: true })
  const presenter = await create_presenter({ connection, window: 0x200001, depth: 24, surface, transport: 'auto' })
  assert.equal(presenter.transport, 'dri3')
  assert.equal(connection.queries.includes('SYNC'), true, 'SYNC is queried for fence teardown')
  await presenter.close()
})

const shim = await load_shim().catch(the_null)

if (shim !== null) {
  await test('putimage reads a real memfd export through the shim', async () => {
    const PROT_READ_WRITE = 3
    const MAP_SHARED = 1
    const width = 8
    const height = 4
    const stride = width * 4
    const pixels = pixels_of(width, height)
    const fd = await shim.memfd_create('presenter-transport', stride * height)
    const mapping = await shim.mmap(stride * height, PROT_READ_WRITE, MAP_SHARED, fd, 0)
    await shim.write_bytes(mapping, pixels)
    await shim.munmap(mapping, stride * height)
    const surface = fake_surface({ fd, width, height, stride })
    const connection = fake_connection({ shim })
    const presenter = await create_presenter({
      connection,
      window: 0x200001,
      depth: 24,
      surface,
      transport: 'putimage',
    })
    await presenter.begin()
    assert.equal(await presenter.present(), true)
    const bands = images(connection)
    assert.equal(bands.length, 1)
    assert.deepEqual([...bands[0].subarray(24)], [...pixels], 'the mmapped pixels reach PutImage')
    await presenter.close()
    await shim.close(fd)
  })
}
