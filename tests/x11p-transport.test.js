// x11p-transport — presenter negotiation is pipelined over the channel, a
// repeated surface export reuses its imported pixmap while tracking the new
// top offset, and frames update a cached export's top before presenting.

import { assert, test } from 'test:runner'
import { create_presenter } from '../src/x11p/presenter.js'
import { create_frames } from '../src/x11p/frames.js'

const QUERY_EXTENSION = 98
const DRI3_MAJOR = 200
const PRESENT_MAJOR = 201
const SYNC_MAJOR = 202
const DRI3_PIXMAP_FROM_BUFFER = 2
const PRESENT_PIXMAP = 1
const FREE_PIXMAP = 54
const ID_BASE = 0x200000

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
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
const ok_reply = () => {
  const reply = new Uint8Array(32)
  reply[0] = 1
  reply[1] = 1
  return reply
}
const packets_in = (bytes) => {
  const out = []
  let at = 0
  while (at + 4 <= bytes.length) {
    const words = bytes[at + 2] | (bytes[at + 3] << 8)
    const length = words * 4
    if (words === 0 || at + length > bytes.length) break
    out.push(bytes.subarray(at, at + length))
    at += length
  }
  return out
}

const queued_channel = (queue) => {
  const sent = []
  const stashed = []
  let reads = 0
  const channel = {
    async send(bytes) {
      sent.push(Uint8Array.from(bytes))
      return bytes.length
    },
    async read_packet() {
      reads += 1
      if (queue.length === 0) throw new Error('no queued reply')
      return queue.shift()
    },
    stash(packet) {
      stashed.push(packet)
    },
  }
  const connection = {
    root: 0x100,
    id_base: ID_BASE,
    max_request: 65535,
    shim: null,
    channel,
    sent,
    stashed,
    get reads() {
      return reads
    },
    send: (bytes, fds = []) => channel.send(bytes, fds),
    async roundtrip(packet) {
      await channel.send(packet)
      return channel.read_packet()
    },
  }
  return connection
}

const wire_connection = () => {
  const sent = []
  const queries = []
  const connection = {
    root: 0x100,
    id_base: ID_BASE,
    max_request: 65535,
    shim: null,
    sent,
    queries,
    async send(packet, fds = []) {
      sent.push({ packet, fds: [...fds] })
      return packet.length
    },
    async roundtrip(packet) {
      sent.push({ packet, fds: [] })
      if (packet[0] === QUERY_EXTENSION) {
        const name = extension_name(packet)
        queries.push(name)
        if (name === 'DRI3') return extension_reply(true, DRI3_MAJOR)
        if (name === 'SYNC') return extension_reply(true, SYNC_MAJOR)
        return extension_reply(name === 'Present', PRESENT_MAJOR)
      }
      return ok_reply()
    },
  }
  return connection
}

const export_surface = (width, height, tops) => {
  let calls = 0
  return {
    get width() {
      return width
    },
    get height() {
      return height
    },
    async export() {
      const top = tops[Math.min(calls, tops.length - 1)]
      calls += 1
      return { fd: 9, width, height, stride: width * 4, top }
    },
    bind_ring() {},
  }
}

await test('presenter negotiation pipelines extension and version queries over the channel', async () => {
  const event = new Uint8Array(32)
  event[0] = 2
  const queue = [
    event,
    extension_reply(true, DRI3_MAJOR),
    extension_reply(true, PRESENT_MAJOR),
    extension_reply(true, SYNC_MAJOR),
    ok_reply(),
    ok_reply(),
    ok_reply(),
  ]
  const connection = queued_channel(queue)
  const surface = export_surface(0, 0, [0])
  const presenter = await create_presenter({ connection, window: 0x200001, depth: 24, surface, transport: 'auto' })
  assert.equal(presenter.transport, 'dri3')
  assert.equal(connection.sent.length, 2, 'one write for the extension queries, one for the version batch')
  assert.equal(connection.reads, 7, 'six replies and one stashed event were read')
  assert.equal(connection.stashed.length, 1, 'events seen on the way are stashed for pump')
  assert.equal(queue.length, 0)
  await presenter.close()
})

await test('a repeated export with the same geometry reuses its DRI3 pixmap and updates the top offset', async () => {
  const connection = wire_connection()
  const surface = export_surface(4, 4, [0, 0, 12])
  const presenter = await create_presenter({
    connection,
    window: 0x200001,
    depth: 24,
    surface,
    transport: 'dri3',
    ring: 1,
  })
  const packets = () => connection.sent.map((entry) => entry.packet)
  const imports = () => packets().filter((packet) => packet[0] === DRI3_MAJOR && packet[1] === DRI3_PIXMAP_FROM_BUFFER)
  const presents = () => packets().filter((packet) => packet[0] === PRESENT_MAJOR && packet[1] === PRESENT_PIXMAP)
  assert.equal(imports().length, 1, 'the initial bind imports the pixmap once')
  await presenter.begin()
  assert.equal(await presenter.present(), true)
  await presenter.begin()
  assert.equal(await presenter.present(), true)
  assert.equal(imports().length, 1, 'the second frame with the same fd and size does not re-import')
  assert.equal(packets().filter((packet) => packet[0] === FREE_PIXMAP).length, 0, 'no pixmap churn between frames')
  assert.equal(presents().length, 2)
  assert.equal(view(presents()[0]).getInt16(26, true), 0, 'the first frame carries the first top')
  assert.equal(view(presents()[1]).getInt16(26, true), 12, 'the second frame carries the updated top')
  await presenter.close()
})

const putimage_shim = (pixels) => {
  const mappings = new Map()
  let next = 1
  return {
    async mmap(size) {
      const pointer = next
      next += 1
      mappings.set(pointer, pixels)
      return pointer
    },
    async munmap(pointer) {
      mappings.delete(pointer)
      return 0
    },
    async read_bytes(pointer, length) {
      return mappings.get(pointer).slice(0, length)
    },
    async close() {
      return 0
    },
  }
}

await test('the putimage fallback syncs its first frame but pipelines steady-state frames', async () => {
  const pixels = Uint8Array.from({ length: 4 * 4 * 4 }, (_, index) => index & 0xff)
  const shim = putimage_shim(pixels)
  const sent = []
  let roundtrips = 0
  const connection = {
    root: 0x100,
    id_base: ID_BASE,
    max_request: 65535,
    shim,
    async send(packet) {
      sent.push(packet)
      return packet.length
    },
    async roundtrip() {
      roundtrips += 1
      return ok_reply()
    },
  }
  const surface = export_surface(4, 4, [0])
  const presenter = await create_presenter({
    connection,
    window: 0x200001,
    depth: 24,
    surface,
    transport: 'putimage',
    ring: 1,
  })
  await presenter.begin()
  assert.equal(await presenter.present(), true)
  assert.equal(roundtrips, 1, 'the first frame checks for an X error or handler side effect')
  await presenter.begin()
  assert.equal(await presenter.present(), true)
  assert.equal(roundtrips, 1, 'steady-state frames do not wait for a server roundtrip')
  assert.equal(sent.filter((packet) => packet[0] === 72).length, 2, 'both frames were sent')
  await presenter.close()
})

await test('frames updates a cached export top before presenting the next frame', async () => {
  const queue = [
    extension_reply(true, DRI3_MAJOR),
    extension_reply(true, PRESENT_MAJOR),
    extension_reply(true, SYNC_MAJOR),
    ok_reply(),
    ok_reply(),
    ok_reply(),
    ok_reply(),
  ]
  const connection = queued_channel(queue)
  const device = {
    queue: {
      writeTexture() {},
      async onSubmittedWorkDone() {
        return null
      },
    },
    createTexture() {
      return {
        destroy() {},
        async exportDmabuf() {
          return { fd: -1, stride: 16 }
        },
      }
    },
  }
  const frames = create_frames({ connection_of: async () => connection, device })
  const frame = (top) => ({
    window: 0x200001,
    depth: 24,
    width: 4,
    height: 4,
    stride: 16,
    bytes: new Uint8Array(64),
    top,
  })
  assert.equal(await frames.present(frame(0)), true)
  assert.equal(await frames.present(frame(12)), true)
  assert.equal(await frames.present(frame(20)), true)
  const present = []
  for (const bytes of connection.sent) {
    for (const packet of packets_in(bytes)) {
      if (packet[0] === PRESENT_MAJOR && packet[1] === PRESENT_PIXMAP) present.push(packet)
    }
  }
  assert.equal(present.length, 3)
  assert.deepEqual(present.map((packet) => view(packet).getInt16(26, true)), [0, 12, 20])
  await frames.close().catch(() => null)
})
