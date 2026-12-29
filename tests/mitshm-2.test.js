// mitshm — segment lifecycle and pixel round-trips through the real shim.

import { assert, test } from 'test:runner'
import { completion_event, MIT_SHM, MIT_SHM_ERROR } from 'rt:x11/server/protocol/mitshm.js'
import { CORE, ERROR } from 'rt:x11/server/protocol/opcodes.js'
import { drawable_image } from '../src/server/drawables.js'
import { fill, renderer_of } from '../src/server/render_ops.js'
import { i16, request, u16, u32 } from './wire.js'
import {
  add_drawable,
  attach_body,
  attach_fd_body,
  bad_seg,
  clipped_put_body,
  create_segment_body,
  deliver,
  detach_body,
  get_body,
  is_error,
  major,
  MAP_SHARED,
  open,
  packet,
  PROT_READ,
  PROT_WRITE,
  put_body,
  read_segment,
  reply_field,
  seeded,
  shim,
  write_segment,
} from './mitshm-helpers.js'

if (shim !== null) {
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

await test('ShmGetImage answers ZPIXMAP with a header-only reply and masked BGRA', async () => {
  const { state, client, shmid, shmseg, drawable } = await seeded(
    2,
    1,
    new Uint8Array([0x10, 0x20, 0x30, 0xff, 0x40, 0x50, 0x60, 0xff]),
  )
  const reply = await deliver(state, client, packet(state, MIT_SHM.GetImage, get_body(drawable, 2, 1, shmseg, 512)))
  assert.equal(reply.bytes[0], 1, 'the packet is a reply')
  assert.equal(reply.bytes[1], 24, 'byte 1 carries the drawable depth')
  assert.equal(reply_field(reply.bytes, 4, 4), 0, 'the pixels travel through the segment, not the wire')
  assert.equal(reply_field(reply.bytes, 8, 4), 0x21, 'the visual comes from the drawable')
  assert.deepEqual(
    [...(await read_segment(shim, shmid, 512, 8))],
    [0x10, 0x20, 0x30, 0x00, 0x40, 0x50, 0x60, 0x00],
    'depth 24 keeps BGR and drops the alpha byte',
  )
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
  assert.deepEqual(
    [...(await read_segment(shim, shmid, 256, 4))],
    [0x00, 0x20, 0x00, 0x00],
    'planeMask 0x0000ff00 keeps the green byte only',
  )
  await shim.shm_free(shmid)
})

await test('ShmGetImage packs XYBITMAP rows on a 32-bit stride', async () => {
  const source = new Uint8Array([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
  const { state, client, shmid, shmseg, drawable } = await seeded(3, 2, source)
  const reply = await deliver(state, client, packet(state, MIT_SHM.GetImage, get_body(drawable, 3, 2, shmseg, 128, 1)))
  assert.equal(reply.bytes[1], 1, 'XYBITMAP reports a depth of one')
  assert.equal(reply_field(reply.bytes, 4, 4), 0, 'the bits travel through the segment')
  assert.deepEqual(
    [...(await read_segment(shim, shmid, 128, 8))],
    [0x01, 0, 0, 0, 0, 0, 0, 0],
    'bit 0x01 is the leftmost pixel and every row is padded to four bytes',
  )
  await shim.shm_free(shmid)
})

await test('ShmGetImage reads the composed frame, not the last scanout', async () => {
  const { state, client } = open()
  const shmid = await shim.shm_new(4096)
  const shmseg = client.base | 0x1d0
  const windowId = client.base | 0x1d1
  const record = {
    type: 'window',
    id: windowId,
    owner: client.id,
    width: 2,
    height: 2,
    depth: 24,
    visual: 0x21,
    parent: state.screen.root,
    mapped: true,
    class: 1,
    x: 0,
    y: 0,
    borderWidth: 0,
    children: [],
    attributes: { backgroundPixel: 0, borderPixel: 0 },
  }
  state.resources.set(windowId, record)
  state.resources.get(state.screen.root).children.push(windowId)
  await deliver(state, client, packet(state, MIT_SHM.Attach, attach_body(shmseg, shmid)))
  const renderer = renderer_of(state)
  fill(state, record, { x: 0, y: 0, width: 2, height: 2 }, 0x00ffffff, 'src')
  const stale = await renderer.readback(state.backend.scanoutImage, { x: 0, y: 0, width: 1, height: 1 })
  assert.deepEqual([...stale], [0, 0, 0, 0], 'a direct read of the scanout is still uncomposed')
  const reply = await deliver(
    state,
    client,
    packet(state, MIT_SHM.GetImage, get_body(state.screen.root, 2, 2, shmseg, 0)),
  )
  assert.equal(reply.bytes[0], 1, 'the root is readable')
  assert.deepEqual(
    [...(await read_segment(shim, shmid, 0, 4))],
    [0xff, 0xff, 0xff, 0x00],
    'the capture sees the window the compositor would show',
  )
  await shim.shm_free(shmid)
})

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
    1,
    1,
    1,
    0xff,
    2,
    2,
    2,
    0xff,
    3,
    3,
    3,
    0xff,
    4,
    4,
    4,
    0xff,
    5,
    5,
    5,
    0xff,
    6,
    6,
    6,
    0xff,
    7,
    7,
    7,
    0xff,
    8,
    8,
    8,
    0xff,
  ])
  await write_segment(shim, shmid, 0, source)
  await deliver(state, client, packet(state, MIT_SHM.Attach, attach_body(shmseg, shmid)))
  add_drawable(state, client, drawable, 4, 2)
  await deliver(state, client, request(CORE.CreateGC, 0, [...u32(gc), ...u32(drawable), ...u32(0)]))
  await deliver(
    state,
    client,
    request(CORE.SetClipRectangles, 0, [
      ...u32(gc),
      ...i16(1),
      ...i16(1),
      ...i16(0),
      ...i16(0),
      ...u16(2),
      ...u16(1),
    ]),
  )
  assert.equal(
    await deliver(
      state,
      client,
      packet(state, MIT_SHM.PutImage, clipped_put_body(drawable, gc, 4, 2, 0, 0, 4, 2, 0, 0, shmseg, 0)),
    ),
    null,
  )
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
  assert.equal(
    await deliver(
      state,
      client,
      packet(state, MIT_SHM.PutImage, clipped_put_body(drawable, 0, 4, 4, 0, 0, 4, 4, -1, -1, shmseg, 0)),
    ),
    null,
  )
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
  await write_segment(shim, shmid, 0, new Uint8Array([0x01, 0, 0, 0]))
  await deliver(state, client, packet(state, MIT_SHM.Attach, attach_body(shmseg, shmid)))
  add_drawable(state, client, drawable, 2, 1, 1)
  assert.equal(
    await deliver(
      state,
      client,
      packet(state, MIT_SHM.PutImage, clipped_put_body(drawable, 0, 2, 1, 0, 0, 2, 1, 0, 0, shmseg, 0, 1, 1)),
    ),
    null,
  )
  const record = state.resources.get(drawable)
  assert.deepEqual([...record.bitmap.subarray(0, 2)], [1, 0], 'XYBitmap bits reach the shadow')
  await shim.shm_free(shmid)
})
