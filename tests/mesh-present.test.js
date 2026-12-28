// mesh-present — frame presentation into the CPU surface and through the
// x11p PutImage presenter, plus mesh presenter error paths.

import { assert, test } from 'test:runner'
import { u16_at, u32_at } from 'rt:x11/wire.js'
import { create_frame_presenter, write_frame_to_surface } from '../src/mesh/present.js'

const CREATE_GC = 55
const FREE_GC = 60
const PUT_IMAGE = 72
const GET_INPUT_FOCUS = 43
const i16_at = (bytes, offset) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt16(offset, true)

const fake_shim = () => {
  const buffers = new Map()
  const mappings = new Map()
  const closed = []
  let next_fd = 10
  let next_pointer = 1_000_000
  const mapping_of = (at) => {
    for (const [base, entry] of mappings) {
      if (at >= base && at < base + entry.size) return { base, entry }
    }
    return null
  }
  return {
    buffers,
    mappings,
    closed,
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
      closed.push(fd)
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

const fake_connection = ({ shim, fail_send = null, fail_roundtrip = null } = {}) => {
  const sent = []
  const roundtrips = []
  const connection = {
    root: 0x7b,
    id_base: 0x200000,
    max_request: 65535,
    shim,
    sent,
    roundtrips,
    fail_send,
    fail_roundtrip,
    async send(packet) {
      if (connection.fail_send !== null) throw connection.fail_send
      sent.push(packet)
      return packet.length
    },
    async roundtrip(packet) {
      roundtrips.push(packet)
      if (connection.fail_roundtrip !== null) throw connection.fail_roundtrip
      const reply = new Uint8Array(32)
      reply[0] = 1
      return reply
    },
  }
  return connection
}

const images = (connection) => connection.sent.filter((packet) => packet[0] === PUT_IMAGE)

const frame_of = (width, height, payload, extra = {}) => ({
  window: 'desktop-a/1/0x400001',
  serial: 1,
  width,
  height,
  format: 'bgra8888',
  full: true,
  rects: [{ x: 0, y: 0, w: width, h: height }],
  payload: Uint8Array.from(payload),
  ...extra,
})

await test('write_frame_to_surface defaults to the full rect and forwards partial rects', async () => {
  const writes = []
  const surface = {
    async write(slot, frame) {
      writes.push([slot, frame])
      return { ok: true }
    },
  }
  const payload = new Uint8Array(16)
  const full = await write_frame_to_surface(surface, 1, frame_of(2, 2, payload))
  assert.ok(full.ok)
  assert.equal(writes[0][0], 1)
  assert.deepEqual(writes[0][1].rects, [{ x: 0, y: 0, w: 2, h: 2 }])
  assert.equal(writes[0][1].full, true)
  assert.equal(writes[0][1].payload.length, 16)
  const partial = {
    metadata: {
      width: 4,
      height: 4,
      full: false,
      rects: [{ x: 1, y: 2, w: 2, h: 1 }],
    },
    payload: Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]),
  }
  await write_frame_to_surface(surface, 0, partial)
  assert.deepEqual(writes[1][1].rects, [{ x: 1, y: 2, w: 2, h: 1 }])
  assert.equal(writes[1][1].full, false)
  assert.equal(writes[1][1].width, 4)
})

await test('a custom presenter receives begin/write/present in order and owns its surface', async () => {
  const calls = []
  const surface = {
    resize(width, height) {
      calls.push(['resize', width, height])
      return { ok: true, width, height }
    },
    async write(slot, frame) {
      calls.push(['write', slot, frame.width, frame.height, frame.rects.length])
      return { ok: true, slot }
    },
    async close() {
      calls.push(['surface.close'])
    },
  }
  const presenter = {
    transport: 'fake',
    async begin() {
      calls.push(['begin'])
      return 3
    },
    async present() {
      calls.push(['present'])
      return true
    },
    async close() {
      calls.push(['presenter.close'])
    },
  }
  const presenter_handle = await create_frame_presenter({ surface, presenter })
  assert.ok(!(presenter_handle instanceof Error))
  assert.equal(presenter_handle.transport, 'fake')
  const frame = frame_of(2, 1, new Array(8).fill(4))
  const shown = await presenter_handle.paint(frame)
  assert.equal(shown.ok, true)
  assert.equal(shown.ack, true)
  assert.equal(shown.transport, 'fake')
  assert.deepEqual(calls, [
    ['resize', 2, 1],
    ['begin'],
    ['write', 3, 2, 1, 1],
    ['present'],
  ])
  await presenter_handle.close()
  assert.deepEqual(calls.at(-1), ['presenter.close'])
  assert.equal(calls.some((entry) => entry[0] === 'surface.close'), false, 'a caller-supplied surface is not closed')
  await presenter_handle.close()
  assert.equal(calls.filter((entry) => entry[0] === 'presenter.close').length, 1, 'close is idempotent')
  const closed = await presenter_handle.paint(frame)
  assert.ok(closed instanceof Error)
  assert.ok(closed.message.includes('closed'))
})

await test('presenter and surface failures come back as error values', async () => {
  const base_surface = {
    resize: () => ({ ok: true }),
    async write() {
      return { ok: true }
    },
  }
  const make = (presenter, surface = base_surface) => create_frame_presenter({ surface, presenter })
  const resize_failure = await make(
    { begin: async () => 0, present: async () => true },
    {
      resize: () => new Error('resize failed'),
      async write() {
        return { ok: true }
      },
    },
  )
  assert.ok((await resize_failure.paint(frame_of(1, 1, new Array(4).fill(1)))).message.includes('resize failed'))
  const write_failure = await make(
    { begin: async () => 0, present: async () => true },
    {
      resize: () => ({ ok: true }),
      async write() {
        return new Error('write failed')
      },
    },
  )
  assert.ok((await write_failure.paint(frame_of(1, 1, new Array(4).fill(1)))).message.includes('write failed'))
  const begin_failure = await make({ begin: async () => new Error('begin failed'), present: async () => true })
  assert.ok((await begin_failure.paint(frame_of(1, 1, new Array(4).fill(1)))).message.includes('begin failed'))
  const reject_failure = await make({ begin: async () => 0, present: async () => false })
  const rejected = await reject_failure.paint(frame_of(1, 1, new Array(4).fill(1)))
  assert.ok(rejected instanceof Error)
  const ok_false = await make({ begin: async () => 0, present: async () => ({ ok: false, errors: ['no'] }) })
  assert.equal((await ok_false.paint(frame_of(1, 1, new Array(4).fill(1)))).ok, false)
  const no_connection = await create_frame_presenter({})
  assert.ok(no_connection instanceof Error)
  const thunk_presenter = await make({
    async present(f) {
      return { ok: true, got: f.width }
    },
  })
  const direct = await thunk_presenter.paint(frame_of(3, 1, new Array(12).fill(1)))
  assert.equal(direct.ok, true)
  assert.equal(direct.ack, true)
})

await test('the PutImage path paints full and partial frames through the memfd surface', async () => {
  const shim = fake_shim()
  const connection = fake_connection({ shim })
  const handle = await create_frame_presenter({
    connection,
    window: 0x200001,
    depth: 24,
    transport: 'putimage',
    gc: 0x2000ab,
  })
  assert.ok(!(handle instanceof Error), handle?.message)
  assert.equal(handle.transport, 'putimage')
  const created_gc = connection.sent.find((packet) => packet[0] === CREATE_GC)
  assert.equal(u32_at(created_gc, 4), 0x2000ab)
  assert.equal(u32_at(created_gc, 8), 0x7b, 'the GC is created on the root')

  const pixels = Array.from({ length: 4 * 2 * 4 }, (_, index) => index & 0xff)
  const first = await handle.paint(frame_of(4, 2, pixels))
  assert.equal(first.ok, true)
  assert.equal(first.ack, true)
  const sent = images(connection)
  assert.equal(sent.length, 1)
  const image = sent[0]
  assert.equal(image[0], PUT_IMAGE)
  assert.equal(image[1], 2, 'ZPixmap')
  assert.equal(u32_at(image, 4), 0x200001)
  assert.equal(u32_at(image, 8), 0x2000ab)
  assert.equal(u16_at(image, 12), 4)
  assert.equal(u16_at(image, 14), 2)
  assert.equal(i16_at(image, 16), 0)
  assert.equal(i16_at(image, 18), 0)
  assert.equal(image[21], 24, 'depth')
  assert.deepEqual([...image.subarray(24)], pixels)
  assert.equal(connection.roundtrips.at(-1)[0], GET_INPUT_FOCUS)
  assert.equal(shim.mappings.size, 2, 'the write and read mappings stay open between frames')

  const patch = [200, 201, 202, 0xff]
  const second = await handle.paint(frame_of(4, 2, patch, {
    full: false,
    serial: 2,
    rects: [{ x: 1, y: 0, w: 1, h: 1 }],
  }))
  assert.equal(second.ok, true)
  const updated = images(connection)
  assert.equal(updated.length, 2)
  const bytes = updated[1].subarray(24)
  assert.equal(bytes.length, 32)
  assert.deepEqual([...bytes.slice(0, 4)], pixels.slice(0, 4), 'untouched pixels survive a partial frame')
  assert.deepEqual([...bytes.slice(4, 8)], patch, 'the damaged pixel is updated')
  assert.deepEqual([...bytes.slice(8, 12)], pixels.slice(8, 12))
  assert.equal(shim.mappings.size, 2, 'the read mapping is reused across frames')

  await handle.close()
  const freed = connection.sent.filter((packet) => packet[0] === FREE_GC)
  assert.equal(freed.length, 1)
  assert.equal(u32_at(freed[0], 4), 0x2000ab)
  assert.equal(shim.mappings.size, 0)
  assert.equal(shim.buffers.size, 0, 'the owned surface memfds are closed')
  await handle.close()
  assert.equal(connection.sent.filter((packet) => packet[0] === FREE_GC).length, 1)
})

await test('auto transport probes DRI3/Present and falls back to PutImage while explicit dri3 reports an error', async () => {
  const shim = fake_shim()
  const connection = fake_connection({ shim })
  const handle = await create_frame_presenter({
    connection,
    window: 0x200001,
    depth: 24,
    gc: 0x2000ac,
  })
  assert.ok(!(handle instanceof Error), handle?.message)
  assert.equal(handle.transport, 'putimage')
  const probes = connection.roundtrips
    .filter((packet) => packet[0] === 98)
    .map((packet) => {
      const length = u16_at(packet, 4)
      return new TextDecoder().decode(packet.subarray(8, 8 + length))
    })
  assert.ok(probes.includes('DRI3'))
  const shown = await handle.paint(frame_of(2, 1, [1, 2, 3, 4, 5, 6, 7, 8]))
  assert.equal(shown.ok, true)
  await handle.close()

  const dri3_only = await create_frame_presenter({
    connection: fake_connection({ shim: fake_shim() }),
    window: 0x200001,
    depth: 24,
    transport: 'dri3',
  })
  assert.ok(dri3_only instanceof Error)
  assert.ok(dri3_only.message.includes('DRI3'))
})

await test('the PutImage path reports connection and surface failures as values', async () => {
  const shim = fake_shim()
  const connection = fake_connection({ shim })
  const handle = await create_frame_presenter({
    connection,
    window: 0x200001,
    depth: 24,
    transport: 'putimage',
    gc: 0x2000ac,
  })
  connection.fail_send = new Error('socket closed')
  const failed = await handle.paint(frame_of(1, 1, [1, 2, 3, 4]))
  assert.ok(failed instanceof Error)
  assert.ok(failed.message.includes('socket closed'))
  await handle.close()

  const no_shim = await create_frame_presenter({
    connection: fake_connection({ shim: null }),
    window: 1,
    depth: 24,
    transport: 'putimage',
  })
  assert.ok(no_shim instanceof Error)
  assert.ok(no_shim.message.includes('shim'))
})
