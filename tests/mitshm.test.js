// mitshm — segment lifecycle and pixel round-trips through the real shim.

import { assert, test } from 'test:runner'
import { MIT_SHM, MIT_SHM_ERROR } from 'rt:x11/server/protocol/mitshm.js'
import { CORE, ERROR } from 'rt:x11/server/protocol/opcodes.js'
import { receive, take_output } from '../src/server/connection.js'
import { free_resource } from 'rt:x11/server/resources.js'
import { drawable_image } from '../src/server/drawables.js'
import { renderer_of } from '../src/server/render_ops.js'
import { request } from './wire.js'
import {
  add_drawable,
  attach_body,
  bad_seg,
  BPP,
  create_pixmap_body,
  deliver,
  detach_body,
  get_body,
  is_error,
  major,
  open,
  packet,
  put_body,
  read_segment,
  settle,
  shim,
  write_segment,
} from './mitshm-helpers.js'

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
      0x00,
      0x00,
      0xff,
      0xff,
      0x00,
      0xff,
      0x00,
      0xff,
      0xff,
      0x00,
      0x00,
      0xff,
      0xff,
      0xff,
      0xff,
      0xff,
    ])
    await write_segment(shim, shmid, 64, source)
    await deliver(state, client, packet(state, MIT_SHM.Attach, attach_body(shmseg, shmid)))
    add_drawable(state, client, drawable, 2, 2)

    assert.equal(
      await deliver(state, client, packet(state, MIT_SHM.PutImage, put_body(drawable, 2, 2, shmseg, 64))),
      null,
    )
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
      attributes: { backgroundPixmap: 0, backgroundPixel: 0, backgroundNone: true, borderPixel: 0 },
    }
    state.resources.set(windowId, record)
    await write_segment(shim, shmid, 0, new Uint8Array([0, 0, 0xff, 0xff, 0, 0, 0xff, 0xff]))
    await deliver(state, client, packet(state, MIT_SHM.Attach, attach_body(shmseg, shmid)))
    assert.equal(record.painted, undefined, 'the window starts unpainted')
    assert.equal(
      await deliver(state, client, packet(state, MIT_SHM.PutImage, put_body(windowId, 2, 2, shmseg, 0))),
      null,
    )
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
    const output = await deliver(
      state,
      client,
      packet(state, MIT_SHM.PutImage, put_body(drawable, 2, 2, shmseg, 0, 24, 1)),
    )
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
    assert.equal(
      await deliver(
        state,
        client,
        packet(state, MIT_SHM.CreatePixmap, create_pixmap_body(pixmap, drawable, 2, 1, 24, shmseg, 32)),
      ),
      null,
    )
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
    assert.equal(
      await deliver(
        state,
        client,
        packet(state, MIT_SHM.CreatePixmap, create_pixmap_body(pixmap, drawable, 2, 1, 1, shmseg, 0)),
      ),
      null,
    )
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
    assert.equal(
      await deliver(state, client, packet(state, MIT_SHM.PutImage, put_body(drawable, 2, 1, shmseg, 0, 1))),
      null,
    )
    const record = state.resources.get(drawable)
    assert.deepEqual([...record.bitmap.subarray(0, 2)], [0, 1], 'bit 1 is set and bit 0 clear')
    const image = drawable_image(state, record)
    const pixels = await renderer_of(state).readback(image, { x: 0, y: 0, width: 2, height: 1 })
    assert.deepEqual([...pixels.subarray(0, 4)], [0, 0, 0, 0], 'the clear bit is transparent')
    assert.deepEqual([...pixels.subarray(4, 8)], [255, 255, 255, 255], 'the set bit is opaque white')
    free_resource(state, drawable)
    await shim.shm_free(shmid)
  })
}
