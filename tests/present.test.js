// present — the pixmap copy into the window and its complete/idle events.

import { test, assert } from 'test:runner'
import { PRESENT } from 'rt:x11/server/protocol/present.js'
import { writer } from 'rt:x11/server/protocol/writer.js'
import { DRI3 } from 'rt:x11/server/protocol/dri3.js'
import { CORE, ERROR, EVENT } from 'rt:x11/server/protocol/opcodes.js'
import { create_state } from '../src/server/state.js'
import { install_extensions } from '../src/server/extensions.js'
import { create_client, receive, take_output } from '../src/server/connection.js'
import { install_software } from '../src/backend/vk/software.js'
import { free_resource } from 'rt:x11/server/resources.js'
import { load_shim } from '../src/backend/shim.js'
import { current_msc } from '../src/backend/vblank.js'
import { sweep_present_tables } from '../src/server/present.js'
import { request, setup_request, u16, u32, i16 } from './wire.js'

const MASK_CONFIGURE = 1
const MASK_COMPLETE = 2
const MASK_ALL = 7
const CONFIGURE_X = 1
const CONFIGURE_Y = 2
const CONFIGURE_WIDTH = 4
const CONFIGURE_HEIGHT = 8
const PROT_READ = 1
const PROT_WRITE = 2
const MAP_SHARED = 1
const PAGE = 4096

const u8 = (value) => [value & 0xff]
const the_null = () => null
const settle = () => new Promise((resolve) => setTimeout(resolve, 50))
const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const open = () => {
  const state = create_state({ width: 8, height: 8, config: { noauth: true } })
  state.backend = { headless: true, kms: { mode: { vrefresh: 120 } }, display: { poll_fds: [] } }
  install_extensions(state)
  install_software(state)
  const client = create_client(state, 0, 'test')
  receive(state, client, setup_request())
  take_output(client)
  return { state, client }
}

const major = (state, name) => state.byName.get(name).major
const deliver = async (state, client, frame, fds = []) => {
  receive(state, client, frame, fds)
  await state.flushReadbacks?.(state)
  await settle()
  await state.flushReadbacks?.(state)
  return take_output(client)
}

const is_error = (output, code) => {
  assert.ok(output !== null, 'expected an error packet')
  assert.equal(output.bytes[0], 0, 'packet type is Error')
  assert.equal(output.bytes[1], code, `error code ${code}`)
  return output
}

const add_window = (state, client, id, width, height, parent = state.screen.root, x = 0, y = 0) => {
  const record = {
    type: 'window', id, owner: client.id, parent, children: [],
    x, y, width, height, borderWidth: 0, depth: 24, mapped: true,
    attributes: { backgroundPixel: 0, eventMasks: new Map() }, properties: new Map(),
  }
  state.resources.set(id, record)
  return record
}

const select_body = (eid, window, mask) => [...u32(eid), ...u32(window), ...u32(mask)]

const configure_body = (window, mask, values) => [
  ...u32(window), ...u16(mask), 0, 0, ...values.flatMap((value) => u32(value)),
]

const pixmap_body = (pixmap, drawable, size, width, height, stride) => [
  ...u32(pixmap), ...u32(drawable), ...u32(size),
  ...u16(width), ...u16(height), ...u16(stride), ...u8(24), ...u8(32),
]

const present_body = (window, pixmap, serial, idleFence = 0, xOffset = 0, yOffset = 0) => [
  ...u32(window), ...u32(pixmap), ...u32(serial), ...u32(0), ...u32(0),
  ...i16(xOffset), ...i16(yOffset), ...u32(0), ...u32(0), ...u32(idleFence),
  ...u32(0), 0, 0, 0, 0,
  ...u32(0), ...u32(0), ...u32(0), ...u32(0), ...u32(0), ...u32(0),
]

const present_timed_body = (window, pixmap, serial, options, target, divisor, remainder) => [
  ...u32(window), ...u32(pixmap), ...u32(serial), ...u32(0), ...u32(0),
  ...i16(0), ...i16(0), ...u32(0), ...u32(0), ...u32(0),
  ...u32(options), 0, 0, 0, 0,
  ...u32(target & 0xffffffff), ...u32(Math.floor(target / 0x100000000)),
  ...u32(divisor & 0xffffffff), ...u32(Math.floor(divisor / 0x100000000)),
  ...u32(remainder & 0xffffffff), ...u32(Math.floor(remainder / 0x100000000)),
]

const complete_at = (bytes, offset) => {
  const data = view(bytes)
  return {
    mode: bytes[offset + 11],
    ust: data.getUint32(offset + 24, true) + data.getUint32(offset + 28, true) * 0x100000000,
    msc: data.getUint32(offset + 32, true) + data.getUint32(offset + 36, true) * 0x100000000,
  }
}

const split = (value) => [value >>> 0, Math.floor(value / 0x100000000)]

const legacy_packet = (sequence, major, evtype, body) => {
  const w = writer({ little: true, size: 64 })
  w.u8(EVENT.GenericEvent).u8(major).u16(sequence)
  const length_at = w.length
  w.u32(0)
  w.u16(evtype)
  body(w)
  w.align()
  w.patch_u32(length_at, w.length / 4 - 8)
  return w.finish()
}

const legacy_complete = (packet, offset, eid, window, serial) => {
  const data = view(packet)
  const ust = split(data.getUint32(offset + 24, true) + data.getUint32(offset + 28, true) * 0x100000000)
  const msc = split(data.getUint32(offset + 32, true) + data.getUint32(offset + 36, true) * 0x100000000)
  return legacy_packet(data.getUint16(offset + 2, true), data.getUint8(offset + 1), 1, (w) => {
    w.u8(0).u8(0).u32(eid).u32(window).u32(serial)
    w.u32(ust[0]).u32(ust[1]).u32(msc[0]).u32(msc[1])
  })
}

const present_synced_body = (window, pixmap, serial, xOffset = 0, yOffset = 0) => [
  ...u32(window), ...u32(pixmap), ...u32(serial), ...u32(0), ...u32(0),
  ...i16(xOffset), ...i16(yOffset), ...u32(0),
  ...u32(0), ...u32(0), ...u32(0), ...u32(0), ...u32(0), ...u32(0),
  ...u32(0), 0, 0, 0, 0,
  ...u32(0), ...u32(0), ...u32(0), ...u32(0), ...u32(0), ...u32(0),
]

const notify_msc_body = (window, serial) => [
  ...u32(window), ...u32(serial), 0, 0, 0, 0,
  ...u32(0), ...u32(0), ...u32(0), ...u32(0), ...u32(0), ...u32(0),
]

const import_pixmap = async (state, client, shim, pixmap, drawable, bytes, width, height) => {
  const stride = width * 4
  const fd = await shim.memfd_create('present-test', bytes.length)
  const mapping = await shim.mmap(bytes.length, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0)
  await shim.write_bytes(mapping, bytes)
  await shim.munmap(mapping, bytes.length)
  const body = pixmap_body(pixmap, drawable, bytes.length, width, height, stride)
  return deliver(state, client, request(major(state, 'DRI3'), DRI3.PixmapFromBuffer, body), [fd])
}

const select_input = (state, client, eid, window, mask) =>
  deliver(state, client, request(major(state, 'PRESENT'), PRESENT.SelectInput, select_body(eid, window, mask)))

const present = (state, client, body) =>
  deliver(state, client, request(major(state, 'PRESENT'), PRESENT.Pixmap, body))

const send_present = (state, client, body) =>
  receive(state, client, request(major(state, 'PRESENT'), PRESENT.Pixmap, body))

const pump = (state) => state.flushReadbacks?.(state)

const is_complete = (bytes, offset, extension, eid, window, serial, kind = 0, mode = 0) => {
  assert.equal(bytes[offset], 35, 'GenericEvent')
  assert.equal(bytes[offset + 1], extension, 'extension byte is the Present major opcode')
  assert.equal(view(bytes).getUint32(offset + 4, true), 2, 'CompleteNotify length is two words')
  assert.equal(view(bytes).getUint16(offset + 8, true), 1, 'evtype CompleteNotify')
  assert.equal(bytes[offset + 10], kind, 'kind')
  assert.equal(bytes[offset + 11], mode, 'mode')
  assert.equal(view(bytes).getUint32(offset + 12, true), eid, 'eid')
  assert.equal(view(bytes).getUint32(offset + 16, true), window, 'window')
  assert.equal(view(bytes).getUint32(offset + 20, true), serial, 'serial')
}

const is_configure = (bytes, offset, extension, eid, window, x, y, width, height) => {
  const data = view(bytes)
  assert.equal(bytes[offset], 35, 'GenericEvent')
  assert.equal(bytes[offset + 1], extension, 'extension byte is the Present major opcode')
  assert.equal(data.getUint32(offset + 4, true), 2, 'ConfigureNotify length is two words')
  assert.equal(data.getUint16(offset + 8, true), 0, 'evtype ConfigureNotify')
  assert.equal(data.getUint16(offset + 10, true), 0, 'pad after evtype')
  assert.equal(data.getUint32(offset + 12, true), eid, 'eid')
  assert.equal(data.getUint32(offset + 16, true), window, 'window')
  assert.equal(data.getInt16(offset + 20, true), x, 'x')
  assert.equal(data.getInt16(offset + 22, true), y, 'y')
  assert.equal(data.getUint16(offset + 24, true), width, 'width')
  assert.equal(data.getUint16(offset + 26, true), height, 'height')
  assert.equal(data.getInt16(offset + 28, true), 0, 'off_x')
  assert.equal(data.getInt16(offset + 30, true), 0, 'off_y')
  assert.equal(data.getUint16(offset + 32, true), width, 'pixmap_width')
  assert.equal(data.getUint16(offset + 34, true), height, 'pixmap_height')
  assert.equal(data.getUint32(offset + 36, true), 0, 'pixmap_flags')
}

const is_idle = (bytes, offset, extension, eid, window, serial, pixmap, idleFence) => {
  assert.equal(bytes[offset], 35, 'GenericEvent')
  assert.equal(bytes[offset + 1], extension, 'extension byte is the Present major opcode')
  assert.equal(view(bytes).getUint32(offset + 4, true), 0, 'IdleNotify length is zero words')
  assert.equal(view(bytes).getUint16(offset + 8, true), 2, 'evtype IdleNotify')
  assert.equal(view(bytes).getUint32(offset + 12, true), eid, 'eid')
  assert.equal(view(bytes).getUint32(offset + 16, true), window, 'window')
  assert.equal(view(bytes).getUint32(offset + 20, true), serial, 'serial')
  assert.equal(view(bytes).getUint32(offset + 24, true), pixmap, 'pixmap')
  assert.equal(view(bytes).getUint32(offset + 28, true), idleFence, 'idle fence')
}

const shim = await load_shim().catch(the_null)

if (shim !== null) {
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
    const output = await deliver(state, client, request(major(state, 'PRESENT'), PRESENT.NotifyMSC, notify_msc_body(window.id, 42)))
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

  await test('Async bypasses the vblank target', async () => {
    const { state, client } = open()
    const window = add_window(state, client, client.base | 0x230, 4, 4)
    const pixmap = client.base | 0x231
    await select_input(state, client, client.base | 0x232, window.id, MASK_COMPLETE)
    await import_pixmap(state, client, shim, pixmap, window.id, Uint8Array.from([1, 2, 3, 4]), 1, 1)
    const target = current_msc(state, Date.now() * 1000) + 10
    const output = await present(state, client, present_timed_body(window.id, pixmap, 3, 1, target, 0, 0))
    assert.ok(output !== null, 'the async completion arrives without waiting for the target')
    assert.ok(complete_at(output.bytes, 0).msc < target, 'it did not wait for the requested vblank')
    free_resource(state, pixmap)
  })

  await test('a flip reports Flip and defers Idle until the CRTC moves off the pixmap', async () => {
    const { state, client } = open()
    const window = add_window(state, client, client.base | 0x240, 2, 2)
    const pixmap = client.base | 0x241
    const eid = client.base | 0x242
    state.resources.set(pixmap, { type: 'pixmap', id: pixmap, owner: client.id, width: 2, height: 2, depth: 24 })
    await select_input(state, client, eid, window.id, MASK_ALL)
    state.backend.presentDirect = async () => true
    state.backend.direct = { pixmap, window: window.id }
    state.backend.directPending = false
    const output = await present(state, client, present_body(window.id, pixmap, 41))
    assert.equal(output.bytes.length, 40, 'Complete only, the pixmap is still scanned out')
    is_complete(output.bytes, 0, major(state, 'PRESENT'), eid, window.id, 41, 0, 1)
    state.backend.direct = { pixmap: client.base | 0x243, window: window.id }
    await pump(state)
    const idle = take_output(client)
    assert.equal(idle.bytes.length, 32, 'Idle after the flip away')
    is_idle(idle.bytes, 0, major(state, 'PRESENT'), eid, window.id, 41, pixmap, 0)
  })

  await test('a flip completion waits for the page flip to complete', async () => {
    const { state, client } = open()
    const window = add_window(state, client, client.base | 0x260, 2, 2)
    const pixmap = client.base | 0x261
    const eid = client.base | 0x262
    state.resources.set(pixmap, { type: 'pixmap', id: pixmap, owner: client.id, width: 2, height: 2, depth: 24 })
    await select_input(state, client, eid, window.id, MASK_ALL)
    state.backend.presentDirect = async () => true
    state.backend.direct = { pixmap, window: window.id }
    state.backend.directPending = true
    const waiting = await present(state, client, present_body(window.id, pixmap, 61))
    assert.equal(waiting, null, 'nothing is reported before the kernel flip event')
    state.backend.direct = { pixmap: client.base | 0x263, window: window.id }
    state.backend.directPending = false
    state.frame = 500
    await pump(state)
    const done = take_output(client)
    assert.equal(done.bytes.length, 72, 'Complete then Idle once the CRTC moved off the pixmap')
    is_complete(done.bytes, 0, major(state, 'PRESENT'), eid, window.id, 61, 0, 1)
    assert.equal(complete_at(done.bytes, 0).msc, 500, 'the completion uses the flipped frame')
    is_idle(done.bytes, 40, major(state, 'PRESENT'), eid, window.id, 61, pixmap, 0)
  })

  await test('PresentOptionCopy keeps the copy path', async () => {
    const { state, client } = open()
    const window = add_window(state, client, client.base | 0x250, 2, 2)
    const pixmap = client.base | 0x251
    const eid = client.base | 0x252
    state.resources.set(pixmap, { type: 'pixmap', id: pixmap, owner: client.id, width: 2, height: 2, depth: 24 })
    await select_input(state, client, eid, window.id, MASK_ALL)
    let attempted = false
    state.backend.presentDirect = async () => {
      attempted = true
      return true
    }
    const output = await present(state, client, present_timed_body(window.id, pixmap, 51, 2, 0, 0, 0))
    assert.equal(attempted, false, 'direct scanout was not attempted')
    is_complete(output.bytes, 0, major(state, 'PRESENT'), eid, window.id, 51, 0, 0)
    assert.equal(output.bytes.length, 72, 'Complete and Idle')
  })

  await test('a present whose window was destroyed is dropped and releases its idle fence', async () => {
    const { state, client } = open()
    const window = add_window(state, client, client.base | 0x270, 2, 2)
    const pixmap = client.base | 0x271
    const fence = client.base | 0x272
    state.resources.set(pixmap, { type: 'pixmap', id: pixmap, owner: client.id, width: 2, height: 2, depth: 24 })
    state.resources.set(fence, { type: 'fence', id: fence, owner: client.id, triggered: false })
    await select_input(state, client, client.base | 0x273, window.id, MASK_ALL)
    const messages = []
    const original = console.error
    console.error = (...args) => messages.push(args.map(String).join(' '))
    try {
      send_present(state, client, present_body(window.id, pixmap, 88, fence))
      state.resources.delete(window.id)
      await settle()
      await pump(state)
    } finally {
      console.error = original
    }
    assert.equal(messages.some((line) => line.includes('present failed')), false, 'no copy error is logged')
    assert.equal(state.resources.get(fence).triggered, true, 'the idle fence is released')
    assert.equal(take_output(client), null, 'no event is sent for a destroyed window')
  })

  await test('a present whose pixmap was destroyed completes without a copy error', async () => {
    const { state, client } = open()
    const window = add_window(state, client, client.base | 0x280, 2, 2)
    const pixmap = client.base | 0x281
    const eid = client.base | 0x282
    const fence = client.base | 0x283
    state.resources.set(pixmap, { type: 'pixmap', id: pixmap, owner: client.id, width: 2, height: 2, depth: 24 })
    state.resources.set(fence, { type: 'fence', id: fence, owner: client.id, triggered: false })
    await select_input(state, client, eid, window.id, MASK_COMPLETE)
    const messages = []
    const original = console.error
    console.error = (...args) => messages.push(args.map(String).join(' '))
    try {
      send_present(state, client, present_body(window.id, pixmap, 89, fence))
      state.resources.delete(pixmap)
      await settle()
      await pump(state)
    } finally {
      console.error = original
    }
    assert.equal(messages.some((line) => line.includes('present failed')), false, 'no copy error is logged')
    assert.equal(state.resources.get(fence).triggered, true, 'the idle fence is released')
    const done = take_output(client)
    assert.equal(done.bytes.length, 40, 'the live window still receives Complete')
    is_complete(done.bytes, 0, major(state, 'PRESENT'), eid, window.id, 89, 0, 0)
  })

  await test('a direct present queued behind an in-flight flip waits for its own flip', async () => {
    const { state, client } = open()
    const window = add_window(state, client, client.base | 0x2a0, 2, 2)
    const pixmap = client.base | 0x2a1
    const eid = client.base | 0x2a2
    state.resources.set(pixmap, { type: 'pixmap', id: pixmap, owner: client.id, width: 2, height: 2, depth: 24 })
    await select_input(state, client, eid, window.id, MASK_COMPLETE)
    let captured = null
    state.backend.flipPending = true
    state.backend.presentDirect = async (target, win, pmp, record) => {
      captured = record
      return true
    }
    send_present(state, client, present_body(window.id, pixmap, 62, 0))
    await settle()
    await pump(state)
    assert.ok(captured !== null, 'the direct present was queued')
    assert.equal(take_output(client), null, 'it does not complete while the earlier flip is pending')
    assert.equal(state.presentFlips.length, 1, 'the direct completion waits for its own flip')
    state.backend.flipPending = false
    state.backend.direct = { pixmap, window: window.id, record: captured }
    state.backend.directPending = true
    await pump(state)
    assert.equal(take_output(client), null, 'it waits for the kernel flip that carries it')
    state.directFlipDone(state, captured, 88, 88000)
    await settle()
    const done = take_output(client)
    assert.ok(done !== null, 'the direct flip completes the present')
    is_complete(done.bytes, 0, major(state, 'PRESENT'), eid, window.id, 62, 0, 1)
    assert.equal(complete_at(done.bytes, 0).msc, 88, 'the completion names the direct flip')
  })

  await test('a direct present completes on the flip event that carried it', async () => {
    const { state, client } = open()
    const window = add_window(state, client, client.base | 0x290, 2, 2)
    const pixmap = client.base | 0x291
    const eid = client.base | 0x292
    state.resources.set(pixmap, { type: 'pixmap', id: pixmap, owner: client.id, width: 2, height: 2, depth: 24 })
    await select_input(state, client, eid, window.id, MASK_COMPLETE)
    state.backend.presentDirect = async (target, win, pmp, record) => {
      target.backend.direct = { pixmap: pmp.id, window: win.id, record }
      target.backend.directPending = true
      return true
    }
    send_present(state, client, present_body(window.id, pixmap, 61, 0))
    await settle()
    await pump(state)
    assert.equal(state.presentFlips.length, 1, 'the direct present waits for its flip')
    assert.equal(take_output(client), null, 'nothing is reported before the flip')
    const record = state.presentFlips[0].record
    state.directFlipDone(state, record, 77, 77000)
    await settle()
    const done = take_output(client)
    is_complete(done.bytes, 0, major(state, 'PRESENT'), eid, window.id, 61, 0, 1)
    assert.equal(complete_at(done.bytes, 0).msc, 77, 'the completion names the flipped MSC')
    assert.equal(state.presentFlips.length, 0, 'the direct present queue is drained')
  })
}

await test('ConfigureWindow emits a Present ConfigureNotify to a selecting client', async () => {
  const { state, client } = open()
  const window = add_window(state, client, client.base | 0x1a0, 4, 4)
  const eid = client.base | 0x1a1
  await select_input(state, client, eid, window.id, MASK_CONFIGURE)
  const mask = CONFIGURE_X | CONFIGURE_Y | CONFIGURE_WIDTH | CONFIGURE_HEIGHT
  const output = await deliver(state, client, request(CORE.ConfigureWindow, 0, configure_body(window.id, mask, [7, 9, 20, 10])))
  assert.equal(output.bytes.length, 40, 'one 40-byte ConfigureNotify')
  assert.equal(view(output.bytes).getUint16(2, true), client.sequence & 0xffff, 'sequence')
  is_configure(output.bytes, 0, major(state, 'PRESENT'), eid, window.id, 7, 9, 20, 10)
})

await test('ConfigureNotify is not sent to a CompleteNotify-only client', async () => {
  const { state, client } = open()
  const window = add_window(state, client, client.base | 0x1b0, 4, 4)
  const other = create_client(state, 0, 'other')
  receive(state, other, setup_request())
  take_output(other)
  await deliver(state, other, request(major(state, 'PRESENT'), PRESENT.SelectInput, select_body(other.base | 0x1b1, window.id, MASK_COMPLETE)))
  const mask = CONFIGURE_WIDTH | CONFIGURE_HEIGHT
  const output = await deliver(state, client, request(CORE.ConfigureWindow, 0, configure_body(window.id, mask, [12, 8])))
  assert.equal(output, null, 'the CompleteNotify-only client got no ConfigureNotify')
})

await test('ConfigureNotify carries the parent-relative position', async () => {
  const { state, client } = open()
  const parent = add_window(state, client, client.base | 0x1c0, 100, 100)
  parent.x = 50
  parent.y = 60
  const window = add_window(state, client, client.base | 0x1c1, 4, 4, parent.id)
  const eid = client.base | 0x1c2
  await select_input(state, client, eid, window.id, MASK_CONFIGURE)
  const mask = CONFIGURE_X | CONFIGURE_Y | CONFIGURE_WIDTH | CONFIGURE_HEIGHT
  const output = await deliver(state, client, request(CORE.ConfigureWindow, 0, configure_body(window.id, mask, [7, 9, 140, 90])))
  assert.equal(output.bytes.length, 40, 'one 40-byte ConfigureNotify')
  is_configure(output.bytes, 0, major(state, 'PRESENT'), eid, window.id, 7, 9, 140, 90)
})

await test('a no-op ConfigureWindow emits no ConfigureNotify', async () => {
  const { state, client } = open()
  const window = add_window(state, client, client.base | 0x1d0, 4, 4)
  const eid = client.base | 0x1d1
  await select_input(state, client, eid, window.id, MASK_CONFIGURE)
  const mask = CONFIGURE_WIDTH | CONFIGURE_HEIGHT
  const output = await deliver(state, client, request(CORE.ConfigureWindow, 0, configure_body(window.id, mask, [4, 4])))
  assert.equal(output, null, 'nothing changed, so no event')
})

await test('a closed client selector gets no ConfigureNotify and does not crash', async () => {
  const { state, client } = open()
  const window = add_window(state, client, client.base | 0x1e0, 4, 4)
  const other = create_client(state, 0, 'other')
  receive(state, other, setup_request())
  take_output(other)
  await deliver(state, other, request(major(state, 'PRESENT'), PRESENT.SelectInput, select_body(other.base | 0x1e1, window.id, MASK_CONFIGURE)))
  other.closed = true
  const mask = CONFIGURE_WIDTH | CONFIGURE_HEIGHT
  const output = await deliver(state, client, request(CORE.ConfigureWindow, 0, configure_body(window.id, mask, [12, 8])))
  assert.equal(output, null, 'the owner selected nothing')
  assert.equal(take_output(other), null, 'the closed selector received nothing')
})
