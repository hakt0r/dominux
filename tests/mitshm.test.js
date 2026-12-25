// mitshm — segment lifecycle and pixel round-trips through the real shim.

import { test, assert } from 'test:runner'
import { MIT_SHM, MIT_SHM_ERROR, completion_event } from 'rt:x11/server/protocol/mitshm.js'
import { CORE, ERROR } from 'rt:x11/server/protocol/opcodes.js'
import { create_state } from '../src/server/state.js'
import { install_extensions } from '../src/server/extensions.js'
import { create_client, receive, take_output } from '../src/server/connection.js'
import { free_resource } from 'rt:x11/server/resources.js'
import { drawable_image } from '../src/server/drawables.js'
import { fill, flush_readbacks, renderer_of } from '../src/server/render_ops.js'
import { load_shim } from '../src/backend/shim.js'
import { request, setup_request, u16, u32, i16 } from './wire.js'

const BPP = 4
const PROT_READ = 1
const PROT_WRITE = 2
const MAP_SHARED = 1
const the_null = () => null

const u8 = (value) => [value & 0xff]
const settle = () => new Promise((resolve) => setTimeout(resolve, 50))

const open = () => {
  const state = create_state({ width: 64, height: 64, config: { noauth: true } })
  state.backend = { headless: true, display: { poll_fds: [] } }
  install_extensions(state)
  const client = create_client(state, 0, 'test')
  receive(state, client, setup_request())
  take_output(client)
  return { state, client }
}

const major = (state) => state.byName.get('MIT-SHM').major
const packet = (state, minor, body) => request(major(state), minor, body)

const deliver = async (state, client, frame, fds = []) => {
  receive(state, client, frame, fds)
  await settle()
  await flush_readbacks(state)
  return take_output(client)
}

const attach_body = (shmseg, shmid, readOnly = 0) => [...u32(shmseg), ...u32(shmid), readOnly, 0, 0, 0]
const attach_fd_body = (shmseg, readOnly = 0) => [...u32(shmseg), readOnly, 0, 0, 0]
const detach_body = (shmseg) => [...u32(shmseg)]
const create_segment_body = (shmseg, size) => [...u32(shmseg), ...u32(size), 0, 0, 0, 0]

const put_body = (drawable, width, height, shmseg, offset, depth = 24, sendEvent = 0, format = 2) => [
  ...u32(drawable), ...u32(0),
  ...u16(width), ...u16(height),
  ...u16(0), ...u16(0), ...u16(width), ...u16(height),
  ...i16(0), ...i16(0),
  ...u8(depth), format, sendEvent ? 1 : 0, 0,
  ...u32(shmseg), ...u32(offset),
]

const get_body = (drawable, width, height, shmseg, offset, format = 2) => [
  ...u32(drawable), ...i16(0), ...i16(0), ...u16(width), ...u16(height),
  ...u32(0xffffffff), ...u8(format), 0, 0, 0,
  ...u32(shmseg), ...u32(offset),
]

const create_pixmap_body = (pixmap, drawable, width, height, depth, shmseg, offset) => [
  ...u32(pixmap), ...u32(drawable), ...u16(width), ...u16(height),
  ...u8(depth), 0, 0, 0, ...u32(shmseg), ...u32(offset),
]

const add_drawable = (state, client, id, width, height, depth = 24) => {
  const record = { type: 'pixmap', id, owner: client.id, width, height, depth, drawable: true, visual: 0x21 }
  state.resources.set(id, record)
  return record
}

const write_segment = async (shim, shmid, offset, bytes) => {
  const pointer = await shim.shmat_flags(shmid, 0)
  const at = await shim.ptr_offset(pointer, offset)
  await shim.write_bytes(at, bytes)
  await shim.shmdt(pointer)
}

const read_segment = async (shim, shmid, offset, length) => {
  const pointer = await shim.shmat_flags(shmid, 0)
  const at = await shim.ptr_offset(pointer, offset)
  const bytes = await shim.read_bytes(at, length)
  await shim.shmdt(pointer)
  return bytes
}

const bad_seg = (state) => state.byName.get('MIT-SHM').firstError

const is_error = (output, code) => {
  assert.ok(output !== null, 'expected an error packet')
  assert.equal(output.bytes[0], 0, 'packet type is Error')
  assert.equal(output.bytes[1], code, `error code ${code}`)
  return output
}

const shim = await load_shim().catch(the_null)

if (shim !== null) {
  await test('Attach maps a SysV segment once per shmid and Detach unmaps the last attach', async () => {
    const { state, client } = open()
    const size = 4096
    const shmid = await shim.shm_new(size)
    assert.ok(shmid >= 0, 'shmget created a segment')
    const first = client.base | 0x100
    const second = client.base | 0x101

    await deliver(state, client, packet(state, MIT_SHM.Attach, attach_body(first, shmid)))
    await deliver(state, client, packet(state, MIT_SHM.Attach, attach_body(second, shmid)))
    const one = state.resources.get(first)
    const two = state.resources.get(second)
    assert.ok(one !== undefined && two !== undefined, 'both shmsegs are resources')
    assert.equal(one.mapping, two.mapping, 'one mapping per (client, shmid)')
    assert.equal(one.mapping.size, size, 'IPC_STAT supplies the size')
    assert.ok(one.mapping.pointer !== null, 'the segment stays mapped')

    assert.equal(await deliver(state, client, packet(state, MIT_SHM.Detach, detach_body(first))), null)
    assert.equal(state.resources.has(first), false, 'Detach frees the shmseg')
    assert.ok(two.mapping.pointer !== null, 'the surviving attach keeps the mapping')

    await deliver(state, client, packet(state, MIT_SHM.Detach, detach_body(second)))
    assert.equal(two.mapping.pointer, null, 'the last Detach unmaps')
    await shim.shm_free(shmid)
  })

  await test('a duplicate shmseg is BadAccess without closing the client', async () => {
    const { state, client } = open()
    const shmid = await shim.shm_new(1024)
    const shmseg = client.base | 0x110
    await deliver(state, client, packet(state, MIT_SHM.Attach, attach_body(shmseg, shmid)))
    const output = await deliver(state, client, packet(state, MIT_SHM.Attach, attach_body(shmseg, shmid)))
    is_error(output, ERROR.Access)
    assert.equal(client.closed, false, 'the connection survives')
    await deliver(state, client, packet(state, MIT_SHM.Detach, detach_body(shmseg)))
    await shim.shm_free(shmid)
  })

  await test('an invalid shmid answers BadSeg asynchronously', async () => {
    const { state, client } = open()
    const shmseg = client.base | 0x120
    const output = await deliver(state, client, packet(state, MIT_SHM.Attach, attach_body(shmseg, 0x7ffffffe)))
    is_error(output, bad_seg(state) + MIT_SHM_ERROR.BadSeg)
    assert.equal(state.resources.has(shmseg), false, 'a failed attach leaves no resource')
    assert.equal(client.closed, false, 'the connection survives')
  })

  await test('ShmPutImage then ShmGetImage round-trips known BGRA bytes', async () => {
    const { state, client } = open()
    const size = 4096
    const shmid = await shim.shm_new(size)
    const shmseg = client.base | 0x130
    const drawable = client.base | 0x131
    const source = new Uint8Array([
      0x00, 0x00, 0xff, 0xff, 0x00, 0xff, 0x00, 0xff,
      0xff, 0x00, 0x00, 0xff, 0xff, 0xff, 0xff, 0xff,
    ])
    await write_segment(shim, shmid, 64, source)
    await deliver(state, client, packet(state, MIT_SHM.Attach, attach_body(shmseg, shmid)))
    add_drawable(state, client, drawable, 2, 2)

    assert.equal(await deliver(state, client, packet(state, MIT_SHM.PutImage, put_body(drawable, 2, 2, shmseg, 64))), null)
    const reply = await deliver(state, client, packet(state, MIT_SHM.GetImage, get_body(drawable, 2, 2, shmseg, 512)))
    assert.equal(reply.bytes[0], 1, 'ShmGetImage replies')
    assert.equal(reply.bytes[1], 24, 'the reply carries the drawable depth')
    const result = await read_segment(shim, shmid, 512, 16)
    const expected = Uint8Array.from(source)
    for (let at = 3; at < expected.length; at += BPP) expected[at] = 0
    assert.deepEqual([...result], [...expected], 'the segment holds the pixels that were drawn')

    await deliver(state, client, packet(state, MIT_SHM.Detach, detach_body(shmseg)))
    await shim.shm_free(shmid)
  })

  await test('ShmPutImage marks a background-None window painted', async () => {
    const { state, client } = open()
    const shmid = await shim.shm_new(4096)
    const shmseg = client.base | 0x134
    const windowId = client.base | 0x135
    const record = {
      type: 'window', id: windowId, owner: client.id, width: 2, height: 2, depth: 24, visual: 0x21,
      parent: state.screen.root, mapped: true, class: 1, x: 0, y: 0, borderWidth: 0, children: [],
      attributes: { backgroundPixmap: 0, backgroundPixel: 0, backgroundNone: true, borderPixel: 0 },
    }
    state.resources.set(windowId, record)
    await write_segment(shim, shmid, 0, new Uint8Array([0, 0, 0xff, 0xff, 0, 0, 0xff, 0xff]))
    await deliver(state, client, packet(state, MIT_SHM.Attach, attach_body(shmseg, shmid)))
    assert.equal(record.painted, undefined, 'the window starts unpainted')
    assert.equal(await deliver(state, client,
      packet(state, MIT_SHM.PutImage, put_body(windowId, 2, 2, shmseg, 0))), null)
    assert.equal(record.painted, true, 'the upload gives the window pixels of its own')
    await deliver(state, client, packet(state, MIT_SHM.Detach, detach_body(shmseg)))
    await shim.shm_free(shmid)
  })

  await test('ShmPutImage with sendEvent emits one MIT-SHM Completion event', async () => {
    const { state, client } = open()
    const shmid = await shim.shm_new(4096)
    const shmseg = client.base | 0x1c0
    const drawable = client.base | 0x1c1
    await write_segment(shim, shmid, 0, new Uint8Array(16))
    await deliver(state, client, packet(state, MIT_SHM.Attach, attach_body(shmseg, shmid)))
    add_drawable(state, client, drawable, 2, 2)
    const seq = client.sequence + 1
    const output = await deliver(state, client,
      packet(state, MIT_SHM.PutImage, put_body(drawable, 2, 2, shmseg, 0, 24, 1)))
    assert.ok(output !== null, 'the completion event is flushed')
    assert.equal(output.bytes.length, 32, 'one 32-byte event')
    const view = new DataView(output.bytes.buffer, output.bytes.byteOffset, output.bytes.byteLength)
    const entry = state.byName.get('MIT-SHM')
    assert.equal(output.bytes[0], entry.firstEvent + 0, 'event base + Completion')
    assert.equal(output.bytes[1], 0, 'bpad0')
    assert.equal(view.getUint16(2, true), seq & 0xffff, 'the PutImage sequence')
    assert.equal(view.getUint32(4, true), drawable, 'the event names the drawable')
    assert.equal(view.getUint16(8, true), MIT_SHM.PutImage, 'minor event')
    assert.equal(output.bytes[10], entry.major, 'major event')
    assert.equal(view.getUint32(12, true), shmseg, 'the segment')
    assert.equal(view.getUint32(16, true), 0, 'the source offset')
    await deliver(state, client, packet(state, MIT_SHM.Detach, detach_body(shmseg)))
    await shim.shm_free(shmid)
  })

  await test('a deferred completion event carries the sequence current at emission', async () => {
    const { state, client } = open()
    const shmid = await shim.shm_new(4096)
    const shmseg = client.base | 0x1d0
    const drawable = client.base | 0x1d1
    await write_segment(shim, shmid, 0, new Uint8Array(16))
    await deliver(state, client, packet(state, MIT_SHM.Attach, attach_body(shmseg, shmid)))
    add_drawable(state, client, drawable, 2, 2)
    const put = packet(state, MIT_SHM.PutImage, put_body(drawable, 2, 2, shmseg, 0, 24, 1))
    const later = request(CORE.NoOperation, 0)
    const joined = new Uint8Array(put.length + later.length)
    joined.set(put, 0)
    joined.set(later, put.length)
    receive(state, client, joined)
    await settle()
    const output = take_output(client)
    assert.ok(output !== null, 'the completion event is flushed')
    const view = new DataView(output.bytes.buffer, output.bytes.byteOffset, output.bytes.byteLength)
    assert.equal(output.bytes[0], state.byName.get('MIT-SHM').firstEvent, 'Completion event')
    assert.equal(view.getUint16(2, true), client.sequence & 0xffff, 'the sequence at emission')
    assert.notEqual(view.getUint16(2, true), (client.sequence - 1) & 0xffff, 'not the older PutImage sequence')
    await deliver(state, client, packet(state, MIT_SHM.Detach, detach_body(shmseg)))
    await shim.shm_free(shmid)
  })

  await test('Attach, PutImage and Detach in one flush keep the segment alive for the upload', async () => {
    const { state, client } = open()
    const shmid = await shim.shm_new(4096)
    const shmseg = client.base | 0x138
    const drawable = client.base | 0x139
    const source = new Uint8Array([0, 0, 255, 255, 0, 255, 0, 255, 255, 0, 0, 255, 255, 255, 255, 255])
    await write_segment(shim, shmid, 0, source)
    add_drawable(state, client, drawable, 2, 2)

    const frames = [
      packet(state, MIT_SHM.Attach, attach_body(shmseg, shmid)),
      packet(state, MIT_SHM.PutImage, put_body(drawable, 2, 2, shmseg, 0)),
      packet(state, MIT_SHM.Detach, detach_body(shmseg)),
    ]
    const joined = new Uint8Array(frames.reduce((sum, frame) => sum + frame.length, 0))
    let offset = 0
    for (const frame of frames) {
      joined.set(frame, offset)
      offset += frame.length
    }
    receive(state, client, joined)
    await settle()
    assert.equal(take_output(client), null, 'no BadShmSeg when the client detaches right after PutImage')
    const image = drawable_image(state, state.resources.get(drawable))
    const pixels = await renderer_of(state).readback(image, { x: 0, y: 0, width: 2, height: 2 })
    assert.deepEqual([...pixels.subarray(0, 4)], [0, 0, 255, 255], 'the fast path still copies the segment')
    await shim.shm_free(shmid)
  })

  await test('ShmGetImage into a read-only segment is BadAccess', async () => {
    const { state, client } = open()
    const shmid = await shim.shm_new(4096)
    const shmseg = client.base | 0x140
    const drawable = client.base | 0x141
    await deliver(state, client, packet(state, MIT_SHM.Attach, attach_body(shmseg, shmid, 1)))
    add_drawable(state, client, drawable, 2, 2)
    const output = await deliver(state, client, packet(state, MIT_SHM.GetImage, get_body(drawable, 2, 2, shmseg, 0)))
    is_error(output, ERROR.Access)
    await deliver(state, client, packet(state, MIT_SHM.Detach, detach_body(shmseg)))
    await shim.shm_free(shmid)
  })

  await test('ShmGetImage rejects an unknown format with BadMatch', async () => {
    const { state, client } = open()
    const shmid = await shim.shm_new(4096)
    const shmseg = client.base | 0x150
    const drawable = client.base | 0x151
    await deliver(state, client, packet(state, MIT_SHM.Attach, attach_body(shmseg, shmid)))
    add_drawable(state, client, drawable, 2, 2)
    const output = await deliver(state, client, packet(state, MIT_SHM.GetImage, get_body(drawable, 2, 2, shmseg, 0, 3)))
    is_error(output, ERROR.Match)
    await deliver(state, client, packet(state, MIT_SHM.Detach, detach_body(shmseg)))
    await shim.shm_free(shmid)
  })

  await test('ShmCreatePixmap seeds the pixmap from the segment and keeps a segment reference', async () => {
    const { state, client } = open()
    const shmid = await shim.shm_new(4096)
    const shmseg = client.base | 0x160
    const drawable = client.base | 0x161
    const pixmap = client.base | 0x162
    const source = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])
    await write_segment(shim, shmid, 32, source)
    await deliver(state, client, packet(state, MIT_SHM.Attach, attach_body(shmseg, shmid)))
    add_drawable(state, client, drawable, 2, 1)
    assert.equal(await deliver(state, client, packet(state, MIT_SHM.CreatePixmap, create_pixmap_body(pixmap, drawable, 2, 1, 24, shmseg, 32))), null)
    const record = state.resources.get(pixmap)
    assert.ok(record !== undefined && record.type === 'pixmap', 'the pixmap exists')
    assert.equal(record.shm.mapping, state.resources.get(shmseg).mapping, 'the pixmap borrows the mapping')
    assert.equal(record.shmMapping, record.shm.mapping, 'the drawable holds a reference')

    const reply = await deliver(state, client, packet(state, MIT_SHM.GetImage, get_body(pixmap, 2, 1, shmseg, 1024)))
    assert.equal(reply.bytes[0], 1, 'the shm pixmap is readable')
    await deliver(state, client, packet(state, MIT_SHM.Detach, detach_body(shmseg)))
    assert.ok(record.shm.mapping.pointer !== null, 'the drawable reference outlives Detach')
    free_resource(state, pixmap)
    assert.equal(record.shm.mapping.pointer, null, 'freeing the pixmap drops the last reference')
    await shim.shm_free(shmid)
  })

  await test('ShmCreatePixmap accepts a depth-1 mask and unpacks its bits', async () => {
    const { state, client } = open()
    const shmid = await shim.shm_new(4096)
    const shmseg = client.base | 0x163
    const drawable = client.base | 0x164
    const pixmap = client.base | 0x165
    await write_segment(shim, shmid, 0, new Uint8Array([0x80, 0, 0, 0]))
    await deliver(state, client, packet(state, MIT_SHM.Attach, attach_body(shmseg, shmid)))
    add_drawable(state, client, drawable, 2, 1, 1)
    assert.equal(await deliver(state, client, packet(state, MIT_SHM.CreatePixmap, create_pixmap_body(pixmap, drawable, 2, 1, 1, shmseg, 0))), null)
    const record = state.resources.get(pixmap)
    assert.equal(record.depth, 1, 'the mask keeps its depth')
    assert.deepEqual([...record.bitmap.subarray(0, 2)], [1, 0], 'the segment bits become the clip-mask shadow')
    free_resource(state, pixmap)
    await shim.shm_free(shmid)
  })

  await test('ShmPutImage into a depth-1 pixmap unpacks the bitmap', async () => {
    const { state, client } = open()
    const shmid = await shim.shm_new(4096)
    const shmseg = client.base | 0x166
    const drawable = client.base | 0x167
    await write_segment(shim, shmid, 0, new Uint8Array([0x40, 0, 0, 0]))
    await deliver(state, client, packet(state, MIT_SHM.Attach, attach_body(shmseg, shmid)))
    add_drawable(state, client, drawable, 2, 1, 1)
    assert.equal(await deliver(state, client, packet(state, MIT_SHM.PutImage, put_body(drawable, 2, 1, shmseg, 0, 1))), null)
    const record = state.resources.get(drawable)
    assert.deepEqual([...record.bitmap.subarray(0, 2)], [0, 1], 'bit 1 is set and bit 0 clear')
    const image = drawable_image(state, record)
    const pixels = await renderer_of(state).readback(image, { x: 0, y: 0, width: 2, height: 1 })
    assert.deepEqual([...pixels.subarray(0, 4)], [0, 0, 0, 0], 'the clear bit is transparent')
    assert.deepEqual([...pixels.subarray(4, 8)], [255, 255, 255, 255], 'the set bit is opaque white')
    free_resource(state, drawable)
    await shim.shm_free(shmid)
  })

  await test('ShmAttachFd maps a memfd passed with the request', async () => {
    const { state, client } = open()
    const size = 4096
    const fd = await shim.memfd_create('mitshm-test', size)
    assert.ok(fd >= 0, 'memfd created')
    const written = new Uint8Array([9, 8, 7, 6])
    const mapping = await shim.mmap(size, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0)
    await shim.write_bytes(mapping, written)
    await shim.munmap(mapping, size)

    const shmseg = client.base | 0x170
    await deliver(state, client, packet(state, MIT_SHM.AttachFd, attach_fd_body(shmseg)), [fd])
    const record = state.resources.get(shmseg)
    assert.ok(record !== undefined, 'AttachFd registers the shmseg')
    assert.equal(record.mapping.size, size, 'fstat supplies the mmap length')
    const bytes = await shim.read_bytes(record.mapping.pointer, 4)
    assert.deepEqual([...bytes], [...written], 'the mapped fd is the request fd')

    await deliver(state, client, packet(state, MIT_SHM.Detach, detach_body(shmseg)))
    assert.equal(record.mapping.pointer, null, 'Detach munmaps the fd segment')
  })

  await test('ShmCreateSegment replies with one fd', async () => {
    const { state, client } = open()
    const shmseg = client.base | 0x180
    const output = await deliver(state, client, packet(state, MIT_SHM.CreateSegment, create_segment_body(shmseg, 8192)))
    assert.equal(output.bytes[0], 1, 'CreateSegment replies')
    assert.equal(output.bytes[1], 1, 'the reply announces one fd')
    assert.equal(output.fds.length, 1, 'the fd travels with the reply')
    assert.equal(await shim.fd_size(output.fds[0]), 8192, 'the memfd has the requested size')
    await shim.close(output.fds[0])
  })
}

await test('an unknown shmseg is BadSeg and the connection survives', async () => {
  const { state, client } = open()
  const drawable = client.base | 0x190
  const shmseg = client.base | 0x191
  add_drawable(state, client, drawable, 2, 2)
  const output = await deliver(state, client, packet(state, MIT_SHM.PutImage, put_body(drawable, 2, 2, shmseg, 0)))
  is_error(output, bad_seg(state) + MIT_SHM_ERROR.BadSeg)
  assert.equal(client.closed, false, 'the connection survives')
})

await test('AttachFd without an fd is a protocol error, not BadRequest', async () => {
  const { state, client } = open()
  const shmseg = client.base | 0x1a0
  const output = await deliver(state, client, packet(state, MIT_SHM.AttachFd, attach_fd_body(shmseg)))
  is_error(output, ERROR.Access)
  assert.equal(client.closed, false, 'the connection survives')
})

await test('completion_event lays out the 32-byte MIT-SHM event', () => {
  const bytes = completion_event(7, { eventBase: 97, drawable: 0x1234, major: 138, shmseg: 0x55, offset: 64 })
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  assert.equal(bytes.length, 32)
  assert.equal(bytes[0], 97)
  assert.equal(bytes[1], 0)
  assert.equal(view.getUint16(2, true), 7)
  assert.equal(view.getUint32(4, true), 0x1234)
  assert.equal(view.getUint16(8, true), MIT_SHM.PutImage)
  assert.equal(bytes[10], 138)
  assert.equal(bytes[11], 0)
  assert.equal(view.getUint32(12, true), 0x55)
  assert.equal(view.getUint32(16, true), 64)
})

await test('Detach of an unknown shmseg is BadSeg', async () => {
  const { state, client } = open()
  const noSuch = (client.base | 0x1b0) >>> 0
  const output = await deliver(state, client, packet(state, MIT_SHM.Detach, detach_body(noSuch)))
  is_error(output, bad_seg(state) + MIT_SHM_ERROR.BadSeg)
})

const reply_field = (bytes, offset, size) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return size === 4 ? view.getUint32(offset, true) : view.getUint16(offset, true)
}

const seeded = async (width, height, source) => {
  const opened = open()
  const shmid = await shim.shm_new(4096)
  const shmseg = opened.client.base | 0x1c0
  const drawable = opened.client.base | 0x1c1
  await write_segment(shim, shmid, 0, source)
  await deliver(opened.state, opened.client, packet(opened.state, MIT_SHM.Attach, attach_body(shmseg, shmid)))
  add_drawable(opened.state, opened.client, drawable, width, height)
  await deliver(opened.state, opened.client, packet(opened.state, MIT_SHM.PutImage, put_body(drawable, width, height, shmseg, 0)))
  return { ...opened, shmid, shmseg, drawable }
}

await test('ShmGetImage answers ZPIXMAP with a header-only reply and masked BGRA', async () => {
  const { state, client, shmid, shmseg, drawable } = await seeded(2, 1, new Uint8Array([0x10, 0x20, 0x30, 0xff, 0x40, 0x50, 0x60, 0xff]))
  const reply = await deliver(state, client, packet(state, MIT_SHM.GetImage, get_body(drawable, 2, 1, shmseg, 512)))
  assert.equal(reply.bytes[0], 1, 'the packet is a reply')
  assert.equal(reply.bytes[1], 24, 'byte 1 carries the drawable depth')
  assert.equal(reply_field(reply.bytes, 4, 4), 0, 'the pixels travel through the segment, not the wire')
  assert.equal(reply_field(reply.bytes, 8, 4), 0x21, 'the visual comes from the drawable')
  assert.deepEqual([...(await read_segment(shim, shmid, 512, 8))], [0x10, 0x20, 0x30, 0x00, 0x40, 0x50, 0x60, 0x00],
    'depth 24 keeps BGR and drops the alpha byte')
  await shim.shm_free(shmid)
})

await test('ShmGetImage keeps only the channels the plane mask names', async () => {
  const { state, client, shmid, shmseg, drawable } = await seeded(1, 1, new Uint8Array([0x10, 0x20, 0x30, 0xff]))
  const body = get_body(drawable, 1, 1, shmseg, 256)
  body[12] = 0x00
  body[13] = 0xff
  body[14] = 0x00
  body[15] = 0x00
  const reply = await deliver(state, client, packet(state, MIT_SHM.GetImage, body))
  assert.equal(reply.bytes[1], 24, 'ZPIXMAP still reports the drawable depth')
  assert.deepEqual([...(await read_segment(shim, shmid, 256, 4))], [0x00, 0x20, 0x00, 0x00],
    'planeMask 0x0000ff00 keeps the green byte only')
  await shim.shm_free(shmid)
})

await test('ShmGetImage packs XYBITMAP rows on a 32-bit stride', async () => {
  const source = new Uint8Array([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
  const { state, client, shmid, shmseg, drawable } = await seeded(3, 2, source)
  const reply = await deliver(state, client, packet(state, MIT_SHM.GetImage, get_body(drawable, 3, 2, shmseg, 128, 1)))
  assert.equal(reply.bytes[1], 1, 'XYBITMAP reports a depth of one')
  assert.equal(reply_field(reply.bytes, 4, 4), 0, 'the bits travel through the segment')
  assert.deepEqual([...(await read_segment(shim, shmid, 128, 8))], [0x80, 0, 0, 0, 0, 0, 0, 0],
    'bit 0x80 is the leftmost pixel and every row is padded to four bytes')
  await shim.shm_free(shmid)
})

await test('ShmGetImage reads the composed frame, not the last scanout', async () => {
  const { state, client } = open()
  const shmid = await shim.shm_new(4096)
  const shmseg = client.base | 0x1d0
  const windowId = client.base | 0x1d1
  const record = {
    type: 'window', id: windowId, owner: client.id, width: 2, height: 2, depth: 24, visual: 0x21,
    parent: state.screen.root, mapped: true, class: 1, x: 0, y: 0, borderWidth: 0, children: [],
    attributes: { backgroundPixel: 0, borderPixel: 0 },
  }
  state.resources.set(windowId, record)
  state.resources.get(state.screen.root).children.push(windowId)
  await deliver(state, client, packet(state, MIT_SHM.Attach, attach_body(shmseg, shmid)))
  const renderer = renderer_of(state)
  fill(state, record, { x: 0, y: 0, width: 2, height: 2 }, 0x00ffffff, 'src')
  const stale = await renderer.readback(state.backend.scanoutImage, { x: 0, y: 0, width: 1, height: 1 })
  assert.deepEqual([...stale], [0, 0, 0, 0], 'a direct read of the scanout is still uncomposed')
  const reply = await deliver(state, client, packet(state, MIT_SHM.GetImage, get_body(state.screen.root, 2, 2, shmseg, 0)))
  assert.equal(reply.bytes[0], 1, 'the root is readable')
  assert.deepEqual([...(await read_segment(shim, shmid, 0, 4))], [0xff, 0xff, 0xff, 0x00],
    'the capture sees the window the compositor would show')
  await shim.shm_free(shmid)
})

const clipped_put_body = (drawable, gc, totalWidth, totalHeight, srcX, srcY, srcWidth, srcHeight, dstX, dstY, shmseg, offset, depth = 24, format = 2) => [
  ...u32(drawable), ...u32(gc),
  ...u16(totalWidth), ...u16(totalHeight),
  ...u16(srcX), ...u16(srcY), ...u16(srcWidth), ...u16(srcHeight),
  ...i16(dstX), ...i16(dstY),
  ...u8(depth), format, 0, 0,
  ...u32(shmseg), ...u32(offset),
]

await test('ShmGetImage reports the copied pixel length in its size field', async () => {
  const { state, client, shmid, shmseg, drawable } = await seeded(2, 1, new Uint8Array(8))
  const reply = await deliver(state, client, packet(state, MIT_SHM.GetImage, get_body(drawable, 2, 1, shmseg, 512)))
  assert.equal(reply_field(reply.bytes, 12, 4), 8, '2x1 depth-24 ZPixmap is eight bytes')
  const bits = await deliver(state, client, packet(state, MIT_SHM.GetImage, get_body(drawable, 3, 2, shmseg, 512, 1)))
  assert.equal(reply_field(bits.bytes, 12, 4), 8, '3x2 XYBITMAP is two 32-bit rows')
  await shim.shm_free(shmid)
})

await test('ShmPutImage crops through the GC clip rectangles', async () => {
  const { state, client } = open()
  const shmid = await shim.shm_new(4096)
  const shmseg = client.base | 0x1e0
  const drawable = client.base | 0x1e1
  const gc = client.base | 0x1e2
  const source = new Uint8Array([
    1, 1, 1, 0xff, 2, 2, 2, 0xff, 3, 3, 3, 0xff, 4, 4, 4, 0xff,
    5, 5, 5, 0xff, 6, 6, 6, 0xff, 7, 7, 7, 0xff, 8, 8, 8, 0xff,
  ])
  await write_segment(shim, shmid, 0, source)
  await deliver(state, client, packet(state, MIT_SHM.Attach, attach_body(shmseg, shmid)))
  add_drawable(state, client, drawable, 4, 2)
  await deliver(state, client, request(CORE.CreateGC, 0, [...u32(gc), ...u32(drawable), ...u32(0)]))
  await deliver(state, client, request(CORE.SetClipRectangles, 0, [
    ...u32(gc), ...i16(1), ...i16(1), ...i16(0), ...i16(0), ...u16(2), ...u16(1),
  ]))
  assert.equal(await deliver(state, client, packet(state, MIT_SHM.PutImage,
    clipped_put_body(drawable, gc, 4, 2, 0, 0, 4, 2, 0, 0, shmseg, 0))), null)
  const image = drawable_image(state, state.resources.get(drawable))
  const pixels = await renderer_of(state).readback(image, { x: 0, y: 0, width: 4, height: 2 })
  const at = (x, y) => [...pixels.subarray((y * 4 + x) * 4, (y * 4 + x) * 4 + 4)]
  assert.deepEqual(at(1, 1), [6, 6, 6, 0xff], 'source (1,1) lands inside the clip')
  assert.deepEqual(at(2, 1), [7, 7, 7, 0xff], 'source (2,1) lands inside the clip')
  assert.deepEqual(at(0, 1), [0, 0, 0, 0], 'outside the clip is untouched')
  assert.deepEqual(at(3, 1), [0, 0, 0, 0], 'past the clip is untouched')
  await shim.shm_free(shmid)
})

await test('ShmPutImage crops a negative destination to the drawable', async () => {
  const { state, client } = open()
  const shmid = await shim.shm_new(4096)
  const shmseg = client.base | 0x1e3
  const drawable = client.base | 0x1e4
  const source = new Uint8Array(4 * 4 * 4)
  for (let index = 0; index < 16; index++) source.set([index, index, index, 0xff], index * 4)
  await write_segment(shim, shmid, 0, source)
  await deliver(state, client, packet(state, MIT_SHM.Attach, attach_body(shmseg, shmid)))
  add_drawable(state, client, drawable, 2, 2)
  assert.equal(await deliver(state, client, packet(state, MIT_SHM.PutImage,
    clipped_put_body(drawable, 0, 4, 4, 0, 0, 4, 4, -1, -1, shmseg, 0))), null)
  const image = drawable_image(state, state.resources.get(drawable))
  const pixels = await renderer_of(state).readback(image, { x: 0, y: 0, width: 2, height: 2 })
  assert.deepEqual([...pixels.subarray(0, 4)], [5, 5, 5, 0xff], 'source (1,1) lands at (0,0)')
  assert.deepEqual([...pixels.subarray(4, 8)], [6, 6, 6, 0xff], 'source (2,1) lands at (1,0)')
  assert.deepEqual([...pixels.subarray(8, 12)], [9, 9, 9, 0xff], 'source (1,2) lands at (0,1)')
  await shim.shm_free(shmid)
})

await test('ShmPutImage accepts an XYBitmap format for a depth-1 pixmap', async () => {
  const { state, client } = open()
  const shmid = await shim.shm_new(4096)
  const shmseg = client.base | 0x1e5
  const drawable = client.base | 0x1e6
  await write_segment(shim, shmid, 0, new Uint8Array([0x80, 0, 0, 0]))
  await deliver(state, client, packet(state, MIT_SHM.Attach, attach_body(shmseg, shmid)))
  add_drawable(state, client, drawable, 2, 1, 1)
  assert.equal(await deliver(state, client, packet(state, MIT_SHM.PutImage,
    clipped_put_body(drawable, 0, 2, 1, 0, 0, 2, 1, 0, 0, shmseg, 0, 1, 1))), null)
  const record = state.resources.get(drawable)
  assert.deepEqual([...record.bitmap.subarray(0, 2)], [1, 0], 'XYBitmap bits reach the shadow')
  await shim.shm_free(shmid)
})
