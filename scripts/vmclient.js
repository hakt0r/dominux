// vmclient — a tiny X11 client that draws a red window and text, then keeps
// the connection open. Runs inside the dominux initramfs under jsrex and uses
// the native shim directly, so the guest needs no libX11 and no Python.

import { dlopen, readMemory, writeMemory } from 'rt:ffi'
import { args } from 'rt:os'
import { appendFile } from 'rt:io'

const WINDOW_X = 100
const WINDOW_Y = 100
const WINDOW_WIDTH = 400
const WINDOW_HEIGHT = 200
const RED = 0xff0000
const WHITE = 0xffffff
const CW_FOREGROUND = 0x0004

const OP = Object.freeze({
  create_window: 1,
  map_window: 8,
  get_input_focus: 43,
  create_gc: 55,
  change_gc: 56,
  poly_fill_rectangle: 70,
  image_text8: 76,
})
const NO_OPERATION = 127
const BUFFER = 65536

const noop = () => {}
const mark = (text) => appendFile('/dev/console', `DOMINUX_MARKER: ${text}\n`).catch(noop)

const fail = (message) => {
  mark(`FAIL client ${message}`)
  throw new Error(message)
}

const pad = (length) => (4 - (length & 3)) & 3

const concat = (parts) => {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

const u16 = (bytes, offset) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(offset, true)
const u32 = (bytes, offset) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, true)

const load_shim = async () => {
  const lib = await dlopen('libdominux.so.1')
  const symbols = await Promise.all([
    lib.symbol('dx_connect_unix', 'i32(str)'),
    lib.symbol('dx_alloc', 'ptr(i64)'),
    lib.symbol('dx_free', 'void(ptr)'),
    lib.symbol('dx_send', 'i64(i32, ptr, i64)'),
    lib.symbol('dx_recv', 'i64(i32, ptr, i64)'),
    lib.symbol('dx_errno', 'i32()'),
  ])
  return {
    connect: symbols[0],
    alloc: symbols[1],
    free: symbols[2],
    send: symbols[3],
    recv: symbols[4],
    errno: symbols[5],
  }
}

const connect = async (shim, path) => {
  const fd = await shim.connect.call(path)
  if (fd < 0) fail(`connect(${path}) errno ${await shim.errno.call()}`)
  return fd
}

const make_reader = (shim, fd, buffer) => {
  let pending = new Uint8Array(0)
  const read = async (count) => {
    while (pending.length < count) {
      const got = Number(await shim.recv.call(fd, buffer, BUFFER))
      if (got <= 0) fail('server closed the connection')
      pending = concat([pending, await readMemory(buffer, got)])
    }
    const taken = pending.subarray(0, count)
    pending = pending.subarray(count)
    return taken
  }
  return read
}

const send_all = async (shim, fd, buffer, bytes) => {
  await writeMemory(buffer, bytes)
  const written = Number(await shim.send.call(fd, buffer, bytes.length))
  if (written !== bytes.length) fail(`short send: ${written} of ${bytes.length}`)
}

const request = (opcode, data, body) => {
  const padded = body.length + pad(body.length)
  const bytes = new Uint8Array(4 + padded)
  const view = new DataView(bytes.buffer)
  view.setUint8(0, opcode)
  view.setUint8(1, data)
  view.setUint16(2, bytes.length / 4, true)
  bytes.set(body, 4)
  return bytes
}

const u32b = (value) => {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setUint32(0, value, true)
  return bytes
}

const setup_request = () => {
  const bytes = new Uint8Array(12)
  const view = new DataView(bytes.buffer)
  view.setUint8(0, 0x6c)
  view.setUint16(2, 11, true)
  view.setUint16(4, 0, true)
  view.setUint16(6, 0, true)
  view.setUint16(8, 0, true)
  return bytes
}

const parse_setup = (reply) => {
  if (reply[0] !== 1) fail(`setup byte 0 is ${reply[0]}`)
  if (reply.length < 40) fail(`setup reply is only ${reply.length} bytes`)
  const vendor_length = u16(reply, 24)
  const after_vendor = 40 + vendor_length + pad(vendor_length)
  const max_request = u16(reply, 26)
  const screens = reply[28]
  const formats = reply[29]
  if (screens < 1) fail('setup advertises no screens')
  const screen = after_vendor + formats * 8
  const root = u32(reply, screen)
  const width = u16(reply, screen + 20)
  const height = u16(reply, screen + 22)
  return { id_base: u32(reply, 12), id_mask: u32(reply, 16), max_request, root, width, height }
}

const read_setup = async (read) => {
  const prefix = await read(8)
  const words = u16(prefix, 6)
  const reply = concat([prefix, await read(words * 4)])
  mark(`CLIENT_SETUP_BYTES ${reply.length} words=${words}`)
  return reply
}

const create_window = (root, wid) => {
  const body = concat([
    u32b(wid), u32b(root),
    u16b(WINDOW_X), u16b(WINDOW_Y),
    u16b(WINDOW_WIDTH), u16b(WINDOW_HEIGHT),
    u16b(0), u16b(1), u32b(0), u32b(0),
  ])
  return request(OP.create_window, 0, body)
}

const u16b = (value) => {
  const bytes = new Uint8Array(2)
  new DataView(bytes.buffer).setUint16(0, value, true)
  return bytes
}

const map_window = (wid) => request(OP.map_window, 0, u32b(wid))

const create_gc = (gc, drawable) => request(OP.create_gc, 0, concat([u32b(gc), u32b(drawable), u32b(0)]))

const change_gc = (gc, pixel) =>
  request(OP.change_gc, 0, concat([u32b(gc), u32b(CW_FOREGROUND), u32b(pixel)]))

const fill_rectangle = (drawable, gc, x, y, width, height) =>
  request(OP.poly_fill_rectangle, 0, concat([
    u32b(drawable), u32b(gc), u16b(x), u16b(y), u16b(width), u16b(height),
  ]))

const image_text8 = (drawable, gc, x, y, text) => {
  const encoded = new TextEncoder().encode(text)
  const body = concat([
    u32b(drawable), u32b(gc), u16b(x), u16b(y),
    new Uint8Array([encoded.length, 0]), encoded,
  ])
  return request(OP.image_text8, 0, body)
}

const get_input_focus = () => request(OP.get_input_focus, 0, new Uint8Array(0))

const main = async () => {
  const [, ...rest] = args()
  const path = rest[0] ?? '/tmp/.X11-unix/X0'
  const shim = await load_shim()
  mark('CLIENT_SHIM')
  const fd = await connect(shim, path)
  mark(`CLIENT_CONNECTED fd=${fd}`)
  const buffer = await shim.alloc.call(BUFFER)
  const read = make_reader(shim, fd, buffer)

  await send_all(shim, fd, buffer, setup_request())
  const setup = parse_setup(await read_setup(read))
  mark(`CLIENT_SETUP root=${setup.root} screen=${setup.width}x${setup.height}`)
  const wid = setup.id_base | 1
  const gc = setup.id_base | 2

  const packets = [
    create_window(setup.root, wid),
    map_window(wid),
    create_gc(gc, setup.root),
    change_gc(gc, RED),
    fill_rectangle(wid, gc, 0, 0, WINDOW_WIDTH, WINDOW_HEIGHT),
    change_gc(gc, WHITE),
    image_text8(wid, gc, 40, 110, 'dominux'),
    get_input_focus(),
  ]
  for (const packet of packets) await send_all(shim, fd, buffer, packet)
  mark('CLIENT_SENT')

  const prefix = await read(32)
  if (prefix[0] === 0) fail(`GetInputFocus error ${prefix[1]}`)
  if (prefix[0] !== 1) fail(`GetInputFocus reply byte 0 is ${prefix[0]}`)
  const extra = u32(prefix, 4) * 4
  if (extra > 0) await read(extra)

  mark(`CLIENT_DREW window=${wid} gc=${gc} root=${setup.root} screen=${setup.width}x${setup.height}`)

  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 1000))
    await send_all(shim, fd, buffer, request(NO_OPERATION, 0, new Uint8Array(0)))
  }
}

const process_argv = () => {
  const raw = globalThis.process?.argv ?? []
  const index = raw.findIndex((value) => String(value).endsWith('vmclient.js'))
  return index >= 0 ? raw.slice(index + 1) : raw.slice(1)
}

main().catch((error) => {
  mark(`FAIL client ${error.message}`)
  throw error
})
