// dri3 — the render node handle, dma-buf pixmap import/export and fences.

import { assert, test } from 'test:runner'
import { DRI3 } from 'rt:x11/server/protocol/dri3.js'
import { CORE, ERROR } from 'rt:x11/server/protocol/opcodes.js'
import { create_state } from '../src/server/state.js'
import { install_extensions } from '../src/server/extensions.js'
import { create_client, receive, take_output } from '../src/server/connection.js'
import { free_resource } from 'rt:x11/server/resources.js'
import { load_shim } from '../src/backend/shim.js'
import { named_body, request, setup_request, u16, u32 } from './wire.js'

const PROT_READ = 1
const PROT_WRITE = 2
const MAP_SHARED = 1
const PAGE = 4096

const u8 = (value) => [value & 0xff]
const the_null = () => null
const settle = () => new Promise((resolve) => setTimeout(resolve, 50))
const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const open = () => {
  const state = create_state({ width: 64, height: 64, config: { noauth: true } })
  state.backend = { headless: true, display: { poll_fds: [] } }
  install_extensions(state)
  const client = create_client(state, 0, 'test')
  receive(state, client, setup_request())
  take_output(client)
  return { state, client }
}

const major = (state) => state.byName.get('DRI3').major
const packet = (state, minor, body = []) => request(major(state), minor, body)

const deliver = async (state, client, frame, fds = []) => {
  receive(state, client, frame, fds)
  await settle()
  return take_output(client)
}

const is_error = (output, code) => {
  assert.ok(output !== null, 'expected an error packet')
  assert.equal(output.bytes[0], 0, 'packet type is Error')
  assert.equal(output.bytes[1], code, `error code ${code}`)
  return output
}

const drawable_body = (state, client, id, width, height) => {
  state.resources.set(id, { type: 'pixmap', id, owner: client.id, width, height, depth: 24 })
  return id
}

const pixmap_body = (pixmap, drawable, size, width, height, stride, depth = 24, bpp = 32) => [
  ...u32(pixmap),
  ...u32(drawable),
  ...u32(size),
  ...u16(width),
  ...u16(height),
  ...u16(stride),
  ...u8(depth),
  ...u8(bpp),
]

const fence_body = (drawable, fence, triggered = 0) => [
  ...u32(drawable),
  ...u32(fence),
  ...u8(triggered),
  0,
  0,
  0,
]

const pixmap_from_buffers_body = (pixmap, drawable, width, height, stride, depth = 24, bpp = 32) => [
  ...u32(pixmap),
  ...u32(drawable),
  1,
  0,
  0,
  0,
  ...u16(width),
  ...u16(height),
  ...u32(stride),
  ...u32(0),
  ...u32(0),
  ...u32(0),
  ...u32(0),
  ...u32(0),
  ...u32(0),
  ...u32(0),
  ...u8(depth),
  ...u8(bpp),
  0,
  0,
  ...u32(0),
  ...u32(0),
]

const make_buffer = async (shim, bytes, size = bytes.length) => {
  const fd = await shim.memfd_create('dri3-test', size)
  const mapping = await shim.mmap(size, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0)
  await shim.write_bytes(mapping, bytes)
  await shim.munmap(mapping, size)
  return fd
}

const shim = await load_shim().catch(the_null)

if (shim !== null) {
  await test('QueryExtension advertises DRI3 and PRESENT with their majors', async () => {
    const { state, client } = open()
    for (const name of ['DRI3', 'PRESENT']) {
      const output = await deliver(state, client, request(CORE.QueryExtension, 0, named_body(name)))
      assert.equal(output.bytes[8], 1, `${name} is present`)
      assert.equal(output.bytes[9], state.byName.get(name).major, `${name} major opcode`)
    }
  })

  await test('QueryVersion answers 1.4 in one 32-byte slot', async () => {
    const { state, client } = open()
    const output = await deliver(state, client, packet(state, DRI3.QueryVersion, [...u32(1), ...u32(4)]))
    assert.equal(output.bytes[0], 1, 'QueryVersion replies')
    assert.equal(output.bytes.length, 32)
    assert.equal(view(output.bytes).getUint32(4, true), 0, 'no extra words')
    assert.equal(view(output.bytes).getUint32(8, true), 1, 'major')
    assert.equal(view(output.bytes).getUint32(12, true), 4, 'minor')
  })

  await test('Open replies nfd=1 with a real render node descriptor', async () => {
    const { state, client } = open()
    const output = await deliver(state, client, packet(state, DRI3.Open, [...u32(state.screen.root), ...u32(0)]))
    assert.equal(output.bytes[0], 1, 'Open replies')
    assert.equal(output.bytes[1], 1, 'the reply announces one fd')
    assert.equal(output.fds.length, 1, 'the fd travels with the reply')
    assert.ok(output.fds[0] >= 0, 'the descriptor is open')
    assert.equal(await shim.fd_size(output.fds[0]), 0, 'a DRM node is not a sized file')
    await shim.close(output.fds[0])
  })

  await test('PixmapFromBuffer keeps the fd and reads it back with the wire stride', async () => {
    const { state, client } = open()
    const drawable = drawable_body(state, client, client.base | 0x100, 2, 2)
    const pixmap = client.base | 0x101
    const pixels = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16])
    const fd = await make_buffer(shim, pixels)
    assert.equal(
      await deliver(state, client, packet(state, DRI3.PixmapFromBuffer, pixmap_body(pixmap, drawable, 16, 2, 2, 8)), [
        fd,
      ]),
      null,
    )
    const record = state.resources.get(pixmap)
    assert.ok(record !== undefined, 'the pixmap is a resource')
    assert.equal(record.width, 2)
    assert.equal(record.height, 2)
    assert.equal(record.stride, 8)
    assert.equal(record.depth, 24)
    const frame = await record.read()
    assert.deepEqual([...frame.bytes], [...pixels], 'the dma-buf bytes are visible')
    assert.equal(frame.stride, 8)
    free_resource(state, pixmap)
  })

  await test('PixmapFromBuffer rejects a foreign id with BadIDChoice', async () => {
    const { state, client } = open()
    const drawable = drawable_body(state, client, client.base | 0x110, 2, 2)
    const fd = await make_buffer(shim, new Uint8Array(16))
    const output = await deliver(
      state,
      client,
      packet(state, DRI3.PixmapFromBuffer, pixmap_body(0x400000, drawable, 16, 2, 2, 8)),
      [fd],
    )
    is_error(output, ERROR.IDChoice)
    assert.equal(client.closed, false, 'the connection survives')
  })

  await test('PixmapFromBuffer with an unknown drawable is BadDrawable', async () => {
    const { state, client } = open()
    const fd = await make_buffer(shim, new Uint8Array(16))
    const output = await deliver(
      state,
      client,
      packet(state, DRI3.PixmapFromBuffer, pixmap_body(client.base | 0x120, client.base | 0x121, 16, 2, 2, 8)),
      [fd],
    )
    is_error(output, ERROR.Drawable)
    assert.equal(state.resources.has(client.base | 0x120), false, 'no resource on the error path')
  })

  await test('PixmapFromBuffer with a short buffer is BadAlloc', async () => {
    const { state, client } = open()
    const drawable = drawable_body(state, client, client.base | 0x130, 2, 2)
    const fd = await make_buffer(shim, new Uint8Array(16))
    const output = await deliver(
      state,
      client,
      packet(state, DRI3.PixmapFromBuffer, pixmap_body(client.base | 0x131, drawable, 8, 2, 2, 8)),
      [fd],
    )
    is_error(output, ERROR.Alloc)
    assert.equal(client.closed, false, 'the connection survives')
  })

  await test('PixmapFromBuffers reads the fixed four-plane layout', async () => {
    const { state, client } = open()
    const drawable = drawable_body(state, client, client.base | 0x170, 3, 2)
    const pixmap = client.base | 0x171
    const pixels = Uint8Array.from(Array.from({ length: 24 }, (_, index) => index + 1))
    const fd = await make_buffer(shim, pixels)
    const body = pixmap_from_buffers_body(pixmap, drawable, 3, 2, 12)
    assert.equal(body.length, 60, 'four stride/offset slots precede depth')
    assert.equal(await deliver(state, client, packet(state, DRI3.PixmapFromBuffers, body), [fd]), null)
    const record = state.resources.get(pixmap)
    assert.ok(record !== undefined, 'the pixmap is a resource')
    assert.equal(record.width, 3)
    assert.equal(record.height, 2)
    assert.equal(record.stride, 12)
    const frame = await record.read()
    assert.deepEqual([...frame.bytes], [...pixels], 'the dma-buf bytes are visible')
    free_resource(state, pixmap)
  })

  await test('PixmapFromBuffers keeps the modifier and plane layout', async () => {
    const { state, client } = open()
    const drawable = drawable_body(state, client, client.base | 0x180, 3, 2)
    const pixmap = client.base | 0x181
    const fd = await make_buffer(shim, new Uint8Array(24))
    const modifier = 0x0200000028a01b04n
    const body = pixmap_from_buffers_body(pixmap, drawable, 3, 2, 12)
    const modifier_at = 52
    const view_of_body = new DataView(new Uint8Array(body).buffer)
    view_of_body.setUint32(modifier_at, Number(modifier & 0xffffffffn), true)
    view_of_body.setUint32(modifier_at + 4, Number(modifier >> 32n), true)
    const with_modifier = [...new Uint8Array(view_of_body.buffer)]
    assert.equal(await deliver(state, client, packet(state, DRI3.PixmapFromBuffers, with_modifier), [fd]), null)
    const record = state.resources.get(pixmap)
    assert.ok(record !== undefined, 'the pixmap is a resource')
    assert.equal(record.modifier, modifier, 'the 64-bit tiled modifier is recorded')
    assert.equal(record.stride, 12, 'the first plane stride is recorded')
    assert.equal(record.offsets[0], 0, 'the first plane offset is recorded')
    free_resource(state, pixmap)
  })

  await test('BufferFromPixmap reopens the dma-buf without stealing it', async () => {
    const { state, client } = open()
    const drawable = drawable_body(state, client, client.base | 0x140, 2, 2)
    const pixmap = client.base | 0x141
    const pixels = Uint8Array.from([10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160])
    const fd = await make_buffer(shim, pixels)
    await deliver(state, client, packet(state, DRI3.PixmapFromBuffer, pixmap_body(pixmap, drawable, 16, 2, 2, 8)), [fd])
    const output = await deliver(state, client, packet(state, DRI3.BufferFromPixmap, [...u32(pixmap)]))
    assert.equal(output.bytes[0], 1, 'BufferFromPixmap replies')
    assert.equal(output.bytes[1], 1, 'one fd')
    assert.equal(view(output.bytes).getUint32(8, true), 16, 'size is stride * height')
    assert.equal(view(output.bytes).getUint16(12, true), 2, 'width')
    assert.equal(view(output.bytes).getUint16(14, true), 2, 'height')
    assert.equal(view(output.bytes).getUint16(16, true), 8, 'stride')
    assert.equal(view(output.bytes).getUint8(18), 24, 'depth')
    assert.equal(view(output.bytes).getUint8(19), 32, 'bpp')
    const mapping = await shim.mmap(16, PROT_READ, MAP_SHARED, output.fds[0], 0)
    const bytes = await shim.read_bytes(mapping, 16)
    assert.deepEqual([...bytes], [...pixels], 'the exported fd carries the pixels')
    await shim.munmap(mapping, 16)
    await shim.close(output.fds[0])
    free_resource(state, pixmap)
  })

  await test('BufferFromPixmap on a CPU pixmap is BadImplementation, not a crash', async () => {
    const { state, client } = open()
    const pixmap = client.base | 0x150
    state.resources.set(pixmap, { type: 'pixmap', id: pixmap, owner: client.id, width: 2, height: 2, depth: 24 })
    const output = await deliver(state, client, packet(state, DRI3.BufferFromPixmap, [...u32(pixmap)]))
    is_error(output, ERROR.Implementation)
    assert.equal(client.closed, false, 'the connection survives')
  })

  await test('FenceFromFD imports the shared fence page', async () => {
    const { state, client } = open()
    const drawable = drawable_body(state, client, client.base | 0x160, 2, 2)
    const fence = client.base | 0x161
    const fd = await shim.memfd_create('dri3-fence', PAGE)
    assert.ok(fd >= 0)
    const shared = await shim.mmap(PAGE, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0)
    await shim.write_bytes(shared, new Uint8Array([0, 0, 0, 0]))
    assert.equal(await deliver(state, client, packet(state, DRI3.FenceFromFD, fence_body(drawable, fence)), [fd]), null)
    const record = state.resources.get(fence)
    assert.ok(record !== undefined && record.type === 'fence', 'the fence is a resource')
    await record.ready
    assert.ok(record.pointer !== null && record.pointer !== undefined, 'the fence page is mapped')
    assert.equal(record.triggered, false, 'initially_triggered was false')
    await shim.munmap(shared, PAGE)
    free_resource(state, fence)
    await settle()
  })

  await test('FDFromFence exports a shared fence page fd', async () => {
    const { state, client } = open()
    const drawable = drawable_body(state, client, client.base | 0x162, 2, 2)
    const fence = client.base | 0x163
    const fd = await shim.memfd_create('dri3-fence', PAGE)
    assert.ok(fd >= 0)
    const shared = await shim.mmap(PAGE, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0)
    await shim.write_bytes(shared, new Uint8Array([0, 0, 0, 0]))
    assert.equal(await deliver(state, client, packet(state, DRI3.FenceFromFD, fence_body(drawable, fence)), [fd]), null)
    const record = state.resources.get(fence)
    await record.ready
    const output = await deliver(state, client, packet(state, DRI3.FDFromFence, [...u32(drawable), ...u32(fence)]))
    assert.equal(output.bytes[0], 1, 'FDFromFence replies')
    assert.equal(output.bytes[1], 1, 'one fd')
    assert.ok(output.fds[0] >= 0, 'the fd is open')
    const mapping = await shim.mmap(PAGE, PROT_READ, MAP_SHARED, output.fds[0], 0)
    assert.deepEqual([...(await shim.read_bytes(mapping, 4))], [0, 0, 0, 0], 'the page starts untriggered')
    const sync_major = state.byName.get('SYNC').major
    assert.equal(await deliver(state, client, request(sync_major, 15, u32(fence))), null, 'TriggerFence')
    await settle()
    assert.deepEqual([...(await shim.read_bytes(mapping, 4))], [1, 0, 0, 0], 'triggering signals the shared page')
    await shim.munmap(mapping, PAGE)
    await shim.close(output.fds[0])
    await shim.munmap(shared, PAGE)
    free_resource(state, fence)
    await settle()
  })

  await test('FDFromFence validates the drawable and fence', async () => {
    const { state, client } = open()
    const output = await deliver(state, client, packet(state, DRI3.FDFromFence, [...u32(0x400000), ...u32(0)]))
    is_error(output, ERROR.Drawable)
  })

  await test('GetSupportedModifiers reports the plane modifier set', async () => {
    const { state, client } = open()
    state.hooks.ext.dri3.modifiers = () => [0n, 0x0100000000000002n]
    const body = [...u32(state.screen.root), ...u8(24), ...u8(32), 0, 0]
    const output = await deliver(state, client, packet(state, DRI3.GetSupportedModifiers, body))
    const reply = view(output.bytes)
    assert.equal(output.bytes[0], 1, 'GetSupportedModifiers replies')
    assert.equal(reply.getUint32(8, true), 2, 'two window modifiers')
    assert.equal(reply.getUint32(12, true), 2, 'two screen modifiers')
    assert.equal(reply.getUint32(32, true), 0, 'linear, low half')
    assert.equal(reply.getUint32(36, true), 0, 'linear, high half')
    assert.equal(reply.getUint32(40, true), 2, 'the tiled modifier, low half')
    assert.equal(reply.getUint32(44, true), 0x01000000, 'the tiled modifier, high half')
    assert.equal(reply.getUint32(48, true), 0, 'screen linear, low half')
    assert.equal(reply.getUint32(56, true), 2, 'screen tiled, low half')
    assert.equal(output.bytes.length, 64, 'fixed header plus two modifier lists')
  })

  await test('GetSupportedModifiers drops AMD DCC modifiers and duplicates', async () => {
    const { state, client } = open()
    const dcc_retile = 0x0200000028a67f04n
    const dcc_plain = 0x0200000028a63f04n
    const amd_tiled = 0x200000028a01f04n
    state.hooks.ext.dri3.modifiers = () => [0n, amd_tiled, dcc_retile, dcc_plain, 0n]
    const body = [...u32(state.screen.root), ...u8(32), ...u8(32), 0, 0]
    const output = await deliver(state, client, packet(state, DRI3.GetSupportedModifiers, body))
    const reply = view(output.bytes)
    assert.equal(output.bytes[0], 1, 'GetSupportedModifiers replies')
    assert.equal(reply.getUint32(8, true), 2, 'two importable window modifiers')
    assert.equal(reply.getUint32(12, true), 2, 'two importable screen modifiers')
    assert.equal(reply.getUint32(32, true), 0, 'linear kept')
    assert.equal(reply.getUint32(40, true), 0x28a01f04, 'AMD tiled kept, low half')
    assert.equal(reply.getUint32(44, true), 0x02000000, 'AMD tiled kept, high half')
    assert.equal(output.bytes.length, 64, 'only the kept modifiers are written')
  })

  await test('GetSupportedModifiers falls back to linear when only DCC modifiers are offered', async () => {
    const { state, client } = open()
    state.hooks.ext.dri3.modifiers = () => [0x0200000028a67f04n, 0x0200000028a63f04n]
    const body = [...u32(state.screen.root), ...u8(24), ...u8(32), 0, 0]
    const output = await deliver(state, client, packet(state, DRI3.GetSupportedModifiers, body))
    const reply = view(output.bytes)
    assert.equal(output.bytes[0], 1, 'GetSupportedModifiers replies')
    assert.equal(reply.getUint32(8, true), 1, 'linear is the single window modifier')
    assert.equal(reply.getUint32(12, true), 1, 'linear is the single screen modifier')
    assert.equal(reply.getUint32(32, true), 0, 'linear, low half')
    assert.equal(reply.getUint32(36, true), 0, 'linear, high half')
  })

  await test('GetSupportedModifiers is empty without a plane', async () => {
    const { state, client } = open()
    const body = [...u32(state.screen.root), ...u8(24), ...u8(32), 0, 0]
    const output = await deliver(state, client, packet(state, DRI3.GetSupportedModifiers, body))
    assert.equal(output.bytes[0], 1, 'GetSupportedModifiers replies')
    assert.equal(view(output.bytes).getUint32(8, true), 0, 'no window modifiers')
    assert.equal(view(output.bytes).getUint32(12, true), 0, 'no screen modifiers')
    assert.equal(output.bytes.length, 32, 'header only')
  })

  await test('GetSupportedModifiers rejects an unknown window', async () => {
    const { state, client } = open()
    const body = [...u32(0x400000), ...u8(24), ...u8(32), 0, 0]
    const output = await deliver(state, client, packet(state, DRI3.GetSupportedModifiers, body))
    is_error(output, ERROR.Window)
  })
}
