// present — the pixmap copy into the window and its complete/idle events.

import { assert, test } from 'test:runner'
import { PRESENT } from 'rt:x11/server/protocol/present.js'
import { writer } from 'rt:x11/server/protocol/writer.js'
import { DRI3 } from 'rt:x11/server/protocol/dri3.js'
import { EVENT } from 'rt:x11/server/protocol/opcodes.js'
import { create_state } from '../src/server/state.js'
import { install_extensions } from '../src/server/extensions.js'
import { create_client, receive, take_output } from '../src/server/connection.js'
import { install_software } from '../src/backend/vk/software.js'
import { load_shim } from '../src/backend/shim.js'
import { i16, request, setup_request, u16, u32 } from './wire.js'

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
    type: 'window',
    id,
    owner: client.id,
    parent,
    children: [],
    x,
    y,
    width,
    height,
    borderWidth: 0,
    depth: 24,
    mapped: true,
    attributes: { backgroundPixel: 0, eventMasks: new Map() },
    properties: new Map(),
  }
  state.resources.set(id, record)
  return record
}

const select_body = (eid, window, mask) => [...u32(eid), ...u32(window), ...u32(mask)]

const configure_body = (window, mask, values) => [
  ...u32(window),
  ...u16(mask),
  0,
  0,
  ...values.flatMap((value) => u32(value)),
]

const pixmap_body = (pixmap, drawable, size, width, height, stride) => [
  ...u32(pixmap),
  ...u32(drawable),
  ...u32(size),
  ...u16(width),
  ...u16(height),
  ...u16(stride),
  ...u8(24),
  ...u8(32),
]

const present_body = (window, pixmap, serial, idleFence = 0, xOffset = 0, yOffset = 0) => [
  ...u32(window),
  ...u32(pixmap),
  ...u32(serial),
  ...u32(0),
  ...u32(0),
  ...i16(xOffset),
  ...i16(yOffset),
  ...u32(0),
  ...u32(0),
  ...u32(idleFence),
  ...u32(0),
  0,
  0,
  0,
  0,
  ...u32(0),
  ...u32(0),
  ...u32(0),
  ...u32(0),
  ...u32(0),
  ...u32(0),
]

const present_timed_body = (window, pixmap, serial, options, target, divisor, remainder) => [
  ...u32(window),
  ...u32(pixmap),
  ...u32(serial),
  ...u32(0),
  ...u32(0),
  ...i16(0),
  ...i16(0),
  ...u32(0),
  ...u32(0),
  ...u32(0),
  ...u32(options),
  0,
  0,
  0,
  0,
  ...u32(target & 0xffffffff),
  ...u32(Math.floor(target / 0x100000000)),
  ...u32(divisor & 0xffffffff),
  ...u32(Math.floor(divisor / 0x100000000)),
  ...u32(remainder & 0xffffffff),
  ...u32(Math.floor(remainder / 0x100000000)),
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
  ...u32(window),
  ...u32(pixmap),
  ...u32(serial),
  ...u32(0),
  ...u32(0),
  ...i16(xOffset),
  ...i16(yOffset),
  ...u32(0),
  ...u32(0),
  ...u32(0),
  ...u32(0),
  ...u32(0),
  ...u32(0),
  ...u32(0),
  ...u32(0),
  0,
  0,
  0,
  0,
  ...u32(0),
  ...u32(0),
  ...u32(0),
  ...u32(0),
  ...u32(0),
  ...u32(0),
]

const notify_msc_body = (window, serial) => [
  ...u32(window),
  ...u32(serial),
  0,
  0,
  0,
  0,
  ...u32(0),
  ...u32(0),
  ...u32(0),
  ...u32(0),
  ...u32(0),
  ...u32(0),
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

const present = (state, client, body) => deliver(state, client, request(major(state, 'PRESENT'), PRESENT.Pixmap, body))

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

export {
  add_window,
  complete_at,
  configure_body,
  CONFIGURE_HEIGHT,
  CONFIGURE_WIDTH,
  CONFIGURE_X,
  CONFIGURE_Y,
  deliver,
  import_pixmap,
  is_complete,
  is_configure,
  is_error,
  is_idle,
  legacy_complete,
  legacy_packet,
  major,
  MAP_SHARED,
  MASK_ALL,
  MASK_COMPLETE,
  MASK_CONFIGURE,
  notify_msc_body,
  open,
  PAGE,
  pixmap_body,
  present,
  present_body,
  present_synced_body,
  present_timed_body,
  PROT_READ,
  PROT_WRITE,
  pump,
  select_body,
  select_input,
  send_present,
  settle,
  shim,
  split,
  the_null,
  u8,
  view,
}
