// present — the pixmap copy into the window and its complete/idle events.

import { assert, test } from 'test:runner'
import { PRESENT } from 'rt:x11/server/protocol/present.js'
import { writer } from 'rt:x11/server/protocol/writer.js'
import { DRI3 } from 'rt:x11/server/protocol/dri3.js'
import { ERROR } from 'rt:x11/server/protocol/opcodes.js'
import { create_client, receive, take_output } from '../src/server/connection.js'
import { free_resource } from 'rt:x11/server/resources.js'
import { current_msc } from '../src/backend/vblank.js'
import { sweep_present_tables } from '../src/server/present.js'
import { request, setup_request, u32 } from './wire.js'
import {
  add_window,
  complete_at,
  deliver,
  import_pixmap,
  is_complete,
  is_error,
  is_idle,
  legacy_complete,
  legacy_packet,
  major,
  MAP_SHARED,
  MASK_ALL,
  MASK_COMPLETE,
  notify_msc_body,
  open,
  PAGE,
  present,
  present_body,
  present_synced_body,
  present_timed_body,
  PROT_READ,
  PROT_WRITE,
  pump,
  select_input,
  send_present,
  settle,
  shim,
  view,
} from './present-helpers.js'

if (shim !== null) {
  await test('QueryVersion caps Present at 1.3 and QueryCapabilities omits Syncobj', async () => {
    const { state, client } = open()
    const extension = major(state, 'PRESENT')
    const version = await deliver(state, client, request(extension, PRESENT.QueryVersion, [...u32(1), ...u32(4)]))
    assert.equal(version.bytes[0], 1, 'QueryVersion replies')
    assert.equal(view(version.bytes).getUint32(8, true), 1, 'major')
    assert.equal(view(version.bytes).getUint32(12, true), 3, 'minor')
    const caps = await deliver(state, client, request(extension, PRESENT.QueryCapabilities, u32(0)))
    assert.equal(caps.bytes[0], 1, 'QueryCapabilities replies')
    assert.equal(view(caps.bytes).getUint32(8, true), 3, 'Async | Fence only')
  })

  await test('PresentPixmap copies the pixmap and emits Complete then Idle', async () => {
    const { state, client } = open()
    const window = add_window(state, client, client.base | 0x100, 4, 4)
    const pixmap = client.base | 0x101
    const eid = client.base | 0x102
    const pixels = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16])
    await select_input(state, client, eid, window.id, MASK_ALL)
    await import_pixmap(state, client, shim, pixmap, window.id, pixels, 2, 2)
    const output = await present(state, client, present_body(window.id, pixmap, 77))
    assert.equal(output.bytes.length, 72, 'one 40-byte CompleteNotify and one 32-byte IdleNotify')
    is_complete(output.bytes, 0, major(state, 'PRESENT'), eid, window.id, 77)
    is_idle(output.bytes, 40, major(state, 'PRESENT'), eid, window.id, 77, pixmap, 0)
    const stored = window.image.pixels
    assert.deepEqual([...stored.subarray(0, 4)], [1, 2, 3, 255], 'top-left pixel is copied, alpha forced opaque')
    assert.deepEqual([...stored.subarray(20, 24)], [13, 14, 15, 255], 'bottom-right pixel is copied')
    free_resource(state, pixmap)
  })

  await test('the shared encoder emits the same bytes as the per-event writer', async () => {
    const { state, client } = open()
    const window = add_window(state, client, client.base | 0x180, 4, 4)
    const pixmap = client.base | 0x181
    const eid = client.base | 0x182
    await select_input(state, client, eid, window.id, MASK_ALL)
    await import_pixmap(state, client, shim, pixmap, window.id, new Uint8Array(16), 2, 2)
    const output = await present(state, client, present_body(window.id, pixmap, 41))
    const complete = legacy_complete(output.bytes, 0, eid, window.id, 41)
    const idle = legacy_packet(view(output.bytes).getUint16(42, true), major(state, 'PRESENT'), 2, (w) => {
      w.pad(2).u32(eid).u32(window.id).u32(41).u32(pixmap).u32(0)
    })
    assert.deepEqual([...output.bytes.subarray(0, 40)], [...complete], 'CompleteNotify is byte-identical')
    assert.deepEqual([...output.bytes.subarray(40)], [...idle], 'IdleNotify is byte-identical')
    free_resource(state, pixmap)
  })

  await test('PresentPixmapSynced is rejected without the syncobj capability', async () => {
    const { state, client } = open()
    const window = add_window(state, client, client.base | 0x108, 4, 4)
    const pixmap = client.base | 0x109
    const eid = client.base | 0x10a
    await select_input(state, client, eid, window.id, MASK_ALL)
    await import_pixmap(state, client, shim, pixmap, window.id, Uint8Array.from([4, 3, 2, 1]), 1, 1)
    const body = present_synced_body(window.id, pixmap, 55)
    const output = await deliver(state, client, request(major(state, 'PRESENT'), PRESENT.PixmapSynced, body))
    assert.equal(output.bytes[0], 0, 'an Error packet')
    assert.equal(output.bytes[1], ERROR.Value, 'Present 1.4 requires Value without Syncobj')
    free_resource(state, pixmap)
  })

  await test('PresentPixmap honours x/y offsets', async () => {
    const { state, client } = open()
    const window = add_window(state, client, client.base | 0x110, 4, 4)
    const pixmap = client.base | 0x111
    const pixels = Uint8Array.from([50, 60, 70, 80])
    await import_pixmap(state, client, shim, pixmap, window.id, pixels, 1, 1)
    await present(state, client, present_body(window.id, pixmap, 1, 0, 2, 1))
    const stored = window.image.pixels
    const at = (1 * 4 + 2) * 4
    assert.deepEqual([...stored.subarray(at, at + 4)], [50, 60, 70, 255], 'the pixmap lands at the offset')
    assert.deepEqual([...stored.subarray(0, 4)], [0, 0, 0, 0], 'the untouched corner stays clear')
    free_resource(state, pixmap)
  })

  await test('the idle fence is triggered after the copy', async () => {
    const { state, client } = open()
    const window = add_window(state, client, client.base | 0x120, 2, 2)
    const pixmap = client.base | 0x121
    const eid = client.base | 0x122
    const fence = client.base | 0x123
    const fd = await shim.memfd_create('present-fence', PAGE)
    const shared = await shim.mmap(PAGE, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0)
    await shim.write_bytes(shared, new Uint8Array([0, 0, 0, 0]))
    await select_input(state, client, eid, window.id, MASK_ALL)
    await import_pixmap(state, client, shim, pixmap, window.id, Uint8Array.from([1, 2, 3, 4]), 1, 1)
    const fence_body = [...u32(pixmap), ...u32(fence), 0, 0, 0, 0]
    await deliver(state, client, request(major(state, 'DRI3'), DRI3.FenceFromFD, fence_body), [fd])
    const output = await present(state, client, present_body(window.id, pixmap, 9, fence))
    is_idle(output.bytes, 40, major(state, 'PRESENT'), eid, window.id, 9, pixmap, fence)
    const word = await shim.read_bytes(shared, 4)
    assert.deepEqual([...word], [1, 0, 0, 0], 'the client xshmfence is triggered')
    await shim.munmap(shared, PAGE)
    free_resource(state, pixmap)
  })

  await test('NotifyMSC emits a CompleteNotify with kind NotifyMSC', async () => {
    const { state, client } = open()
    const window = add_window(state, client, client.base | 0x130, 2, 2)
    const eid = client.base | 0x131
    await select_input(state, client, eid, window.id, MASK_COMPLETE)
    const output = await deliver(
      state,
      client,
      request(major(state, 'PRESENT'), PRESENT.NotifyMSC, notify_msc_body(window.id, 42)),
    )
    assert.equal(output.bytes.length, 40)
    is_complete(output.bytes, 0, major(state, 'PRESENT'), eid, window.id, 42, 1)
  })

  await test('SelectInput with an empty mask removes the context', async () => {
    const { state, client } = open()
    const window = add_window(state, client, client.base | 0x140, 2, 2)
    const pixmap = client.base | 0x141
    const eid = client.base | 0x142
    await select_input(state, client, eid, window.id, MASK_ALL)
    await select_input(state, client, eid, window.id, 0)
    await import_pixmap(state, client, shim, pixmap, window.id, Uint8Array.from([1, 2, 3, 4]), 1, 1)
    assert.equal(await present(state, client, present_body(window.id, pixmap, 1)), null)
    assert.equal(state.presentSelections.has(eid), false, 'the event context is gone')
    free_resource(state, pixmap)
  })

  await test('a closed client releases its event id to the next client', async () => {
    const { state, client } = open()
    const window = add_window(state, client, client.base | 0x143, 2, 2)
    const eid = client.base | 0x144
    assert.equal(await select_input(state, client, eid, window.id, MASK_ALL), null, 'the first client selects')
    const next = create_client(state, 0, 'next')
    receive(state, next, setup_request())
    take_output(next)
    client.closed = true
    assert.equal(await select_input(state, next, eid, window.id, MASK_ALL), null, 'the freed id is reusable')
    assert.equal(state.presentSelections.get(eid).client, next, 'the new client owns the id')
  })

  await test('a live client keeps its event id to itself', async () => {
    const { state, client } = open()
    const window = add_window(state, client, client.base | 0x145, 2, 2)
    const eid = client.base | 0x146
    assert.equal(await select_input(state, client, eid, window.id, MASK_ALL), null, 'the first client selects')
    const output = await select_input(state, client, eid, window.id, MASK_ALL)
    assert.equal(output, null, 'the same client may reselect')
    const other = create_client(state, 0, 'other')
    receive(state, other, setup_request())
    take_output(other)
    is_error(await select_input(state, other, eid, window.id, MASK_ALL), ERROR.IDChoice)
  })

  await test('PresentPixmap without a selection copies but emits nothing', async () => {
    const { state, client } = open()
    const window = add_window(state, client, client.base | 0x150, 2, 2)
    const pixmap = client.base | 0x151
    await import_pixmap(state, client, shim, pixmap, window.id, Uint8Array.from([9, 8, 7, 6]), 1, 1)
    assert.equal(await present(state, client, present_body(window.id, pixmap, 1)), null)
    assert.deepEqual([...window.image.pixels.subarray(0, 4)], [9, 8, 7, 255], 'the copy still happens')
    free_resource(state, pixmap)
  })

  await test('destroyed windows leave no pacing marks or selections behind', async () => {
    const { state, client } = open()
    const window = add_window(state, client, client.base | 0x150, 2, 2)
    const pixmap = client.base | 0x151
    const eid = client.base | 0x152
    await select_input(state, client, eid, window.id, MASK_ALL)
    await import_pixmap(state, client, shim, pixmap, window.id, new Uint8Array(16), 2, 2)
    await present(state, client, present_body(window.id, pixmap, 1))
    assert.equal(state.presentMarks.size, 1, 'the window has a pacing mark')
    assert.equal(state.presentSelections.size, 1, 'the window has a selection')
    state.resources.delete(window.id)
    free_resource(state, pixmap)
    sweep_present_tables(state, Date.now() + 2000)
    assert.equal(state.presentMarks.size, 0, 'the pacing mark died with the window')
    assert.equal(state.presentSelections.size, 0, 'the selection died with the window')
  })

  await test('repeated presents on one window do not grow the tables', async () => {
    const { state, client } = open()
    const window = add_window(state, client, client.base | 0x153, 2, 2)
    const pixmap = client.base | 0x154
    const eid = client.base | 0x155
    await select_input(state, client, eid, window.id, MASK_ALL)
    await import_pixmap(state, client, shim, pixmap, window.id, new Uint8Array(16), 2, 2)
    for (let serial = 1; serial <= 30; serial++) await present(state, client, present_body(window.id, pixmap, serial))
    assert.equal(state.presentMarks.size, 1, 'one mark per presenting window')
    assert.equal(state.presentSelections.size, 1, 'one selection per client event id')
    free_resource(state, pixmap)
  })

  await test('an unknown window is BadWindow and the connection survives', async () => {
    const { state, client } = open()
    const pixmap = client.base | 0x160
    add_window(state, client, client.base | 0x161, 2, 2)
    const output = await present(state, client, present_body(client.base | 0x162, pixmap, 1))
    is_error(output, ERROR.Window)
    assert.equal(client.closed, false, 'the connection survives')
  })

  await test('an unknown pixmap is BadPixmap', async () => {
    const { state, client } = open()
    const window = add_window(state, client, client.base | 0x170, 2, 2)
    const output = await present(state, client, present_body(window.id, client.base | 0x171, 1))
    is_error(output, ERROR.Pixmap)
  })

  await test('a depth mismatch is BadMatch', async () => {
    const { state, client } = open()
    const window = add_window(state, client, client.base | 0x180, 2, 2)
    const pixmap = client.base | 0x181
    state.resources.set(pixmap, { type: 'pixmap', id: pixmap, owner: client.id, width: 2, height: 2, depth: 32 })
    const output = await present(state, client, present_body(window.id, pixmap, 1))
    is_error(output, ERROR.Match)
  })

  await test('SelectInput on an unknown window is BadWindow', async () => {
    const { state, client } = open()
    const output = await select_input(state, client, client.base | 0x190, client.base | 0x191, MASK_ALL)
    is_error(output, ERROR.Window)
  })

  await test('target_msc=0 queues consecutive vblanks', async () => {
    const { state, client } = open()
    const window = add_window(state, client, client.base | 0x200, 4, 4)
    const pixmap = client.base | 0x201
    await select_input(state, client, client.base | 0x202, window.id, MASK_COMPLETE)
    await import_pixmap(state, client, shim, pixmap, window.id, Uint8Array.from([1, 2, 3, 4]), 1, 1)
    send_present(state, client, present_body(window.id, pixmap, 1))
    send_present(state, client, present_body(window.id, pixmap, 2))
    await settle()
    await pump(state)
    const output = take_output(client)
    assert.equal(output.bytes.length, 80, 'two completions')
    const first = complete_at(output.bytes, 0)
    const second = complete_at(output.bytes, 40)
    assert.equal(second.msc - first.msc, 1, 'back-to-back presents take consecutive vblanks')
    assert.equal(second.ust - first.ust, 8333, 'one panel period apart')
    free_resource(state, pixmap)
  })

  await test('a scheduled target beyond two frames is honoured exactly', async () => {
    const { state, client } = open()
    const window = add_window(state, client, client.base | 0x210, 4, 4)
    const pixmap = client.base | 0x211
    await select_input(state, client, client.base | 0x212, window.id, MASK_COMPLETE)
    await import_pixmap(state, client, shim, pixmap, window.id, Uint8Array.from([1, 2, 3, 4]), 1, 1)
    const target = current_msc(state, Date.now() * 1000) + 5
    const output = await present(state, client, present_timed_body(window.id, pixmap, 9, 0, target, 0, 0))
    assert.equal(complete_at(output.bytes, 0).msc, target, 'the clamp to current+2 is gone')
    free_resource(state, pixmap)
  })

  await test('divisor 2 presents every second vblank', async () => {
    const { state, client } = open()
    const window = add_window(state, client, client.base | 0x220, 4, 4)
    const pixmap = client.base | 0x221
    await select_input(state, client, client.base | 0x222, window.id, MASK_COMPLETE)
    await import_pixmap(state, client, shim, pixmap, window.id, Uint8Array.from([1, 2, 3, 4]), 1, 1)
    send_present(state, client, present_timed_body(window.id, pixmap, 1, 0, 0, 2, 0))
    send_present(state, client, present_timed_body(window.id, pixmap, 2, 0, 0, 2, 0))
    await settle()
    await pump(state)
    const output = take_output(client)
    const first = complete_at(output.bytes, 0)
    const second = complete_at(output.bytes, 40)
    assert.equal(second.msc - first.msc, 2, 'two MSCs per present')
    assert.equal(second.ust - first.ust, 16666, 'two panel periods')
    free_resource(state, pixmap)
  })
}
