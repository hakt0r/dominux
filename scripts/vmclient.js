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
const BLUE = 0xff0000ff
const GREEN = 0xff00ff00
const CW_FOREGROUND = 0x0004
const CW_LINE_WIDTH = 0x0010
const ANIM_FRAMES = 60
const ANIM_DELAY = 50
const ANIM_SIZE = 40
const ANIM_Y = 20
const ALIVE_MS = 1000

const OP = Object.freeze({
  create_window: 1,
  map_window: 8,
  query_pointer: 38,
  get_input_focus: 43,
  create_gc: 55,
  change_gc: 56,
  poly_line: 65,
  poly_segment: 66,
  poly_fill_rectangle: 70,
  image_text8: 76,
  query_extension: 98,
})
const RENDER = Object.freeze({
  query_version: 0,
  create_picture: 4,
  composite: 8,
  fill_rectangles: 26,
  create_solid_fill: 33,
})
const PICT_OP_OVER = 3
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
const i16 = (bytes, offset) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt16(offset, true)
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

const read_reply = async (read) => {
  const header = await read(32)
  const extra = u32(header, 4) * 4
  return extra > 0 ? concat([header, await read(extra)]) : header
}

const error_detail = (reply) => {
  const code = reply[1]
  const seq = u16(reply, 2)
  const value = u32(reply, 4)
  const minor = u16(reply, 8)
  const major = reply[10]
  return `error code=${code} major=${major} minor=${minor} value=${value} seq=${seq}`
}

const expect_reply = (reply, label) => {
  if (reply[0] === 0) fail(`${label} rejected: ${error_detail(reply)}`)
  if (reply[0] !== 1) fail(`${label} reply byte 0 is ${reply[0]}`)
  return reply
}

const query = async (shim, fd, buffer, read, packet, label) => {
  await send_all(shim, fd, buffer, packet)
  return expect_reply(await read_reply(read), label)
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

const i16b = (value) => {
  const bytes = new Uint8Array(2)
  new DataView(bytes.buffer).setInt16(0, value, true)
  return bytes
}

const map_window = (wid) => request(OP.map_window, 0, u32b(wid))

const create_gc = (gc, drawable) => request(OP.create_gc, 0, concat([u32b(gc), u32b(drawable), u32b(0)]))

const change_gc_values = (gc, mask, values) =>
  request(OP.change_gc, 0, concat([u32b(gc), u32b(mask), ...values.map(u32b)]))

const change_gc = (gc, pixel) => change_gc_values(gc, CW_FOREGROUND, [pixel])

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

const poly_line = (drawable, gc, points) =>
  request(OP.poly_line, 0, concat([
    u32b(drawable), u32b(gc), ...points.map((point) => concat([i16b(point.x), i16b(point.y)])),
  ]))

const poly_segment = (drawable, gc, segments) =>
  request(OP.poly_segment, 0, concat([
    u32b(drawable), u32b(gc),
    ...segments.map((segment) => concat([i16b(segment.x1), i16b(segment.y1), i16b(segment.x2), i16b(segment.y2)])),
  ]))

const query_pointer = (window) => request(OP.query_pointer, 0, u32b(window))

const query_extension = (name) => {
  const encoded = new TextEncoder().encode(name)
  return request(OP.query_extension, 0, concat([u16b(encoded.length), u16b(0), encoded]))
}

const render_request = (major, minor, body) => request(major, minor, body)

const render_query_version = (major, client_major, client_minor) =>
  render_request(major, RENDER.query_version, concat([u32b(client_major), u32b(client_minor)]))

const render_solid_fill = (major, pid, argb) =>
  render_request(major, RENDER.create_solid_fill, concat([
    u32b(pid),
    u16b(((argb >>> 16) & 0xff) * 0x101),
    u16b(((argb >>> 8) & 0xff) * 0x101),
    u16b((argb & 0xff) * 0x101),
    u16b(((argb >>> 24) & 0xff) * 0x101),
  ]))

const render_create_picture = (major, pid, drawable, format) =>
  render_request(major, RENDER.create_picture, concat([u32b(pid), u32b(drawable), u32b(format), u32b(0)]))

const render_fill_rectangles = (major, picture, argb, rectangles) =>
  render_request(major, RENDER.fill_rectangles, concat([
    new Uint8Array([PICT_OP_OVER, 0, 0, 0]), u32b(picture), u32b(argb),
    ...rectangles.map((rect) => concat([i16b(rect.x), i16b(rect.y), u16b(rect.width), u16b(rect.height)])),
  ]))

const render_composite = (major, op, src, mask, dst, srcX, srcY, maskX, maskY, dstX, dstY, width, height) =>
  render_request(major, RENDER.composite, concat([
    new Uint8Array([op, 0, 0, 0]),
    u32b(src), u32b(mask), u32b(dst),
    i16b(srcX), i16b(srcY), i16b(maskX), i16b(maskY), i16b(dstX), i16b(dstY),
    u16b(width), u16b(height),
  ]))

const get_input_focus = () => request(OP.get_input_focus, 0, new Uint8Array(0))

const check_ok = async (shim, fd, buffer, read, packet, label) => {
  await send_all(shim, fd, buffer, concat([packet, get_input_focus()]))
  return expect_reply(await read_reply(read), label)
}

const prove_render = async (shim, fd, buffer, read) => {
  const extension = await query(shim, fd, buffer, read, query_extension('RENDER'), 'QueryExtension RENDER')
  const present = extension[8] ?? 0
  const major = extension[9] ?? 0
  if (present !== 1) fail(`RENDER extension absent present=${present}`)
  mark(`CLIENT_RENDER present=${present} major=${major}`)
  return major
}

const prove_render_version = async (shim, fd, buffer, read, major) => {
  const version = await query(shim, fd, buffer, read, render_query_version(major, 0, 11), 'Render QueryVersion')
  if (version.length < 32) fail(`Render QueryVersion reply is ${version.length} bytes`)
  const version_major = u32(version, 8)
  const version_minor = u32(version, 12)
  mark(`CLIENT_RENDER_VERSION major=${version_major} minor=${version_minor}`)
}

const prove_render_ops = async (shim, fd, buffer, read, major, setup, wid) => {
  const blue_source = setup.id_base | 3
  const window_picture = setup.id_base | 4
  const green_source = setup.id_base | 5
  const green_picture = setup.id_base | 6
  await check_ok(shim, fd, buffer, read, render_solid_fill(major, blue_source, BLUE), 'Render CreateSolidFill blue')
  await check_ok(shim, fd, buffer, read, render_create_picture(major, window_picture, wid, 0), 'Render CreatePicture window')
  await check_ok(shim, fd, buffer, read,
    render_fill_rectangles(major, window_picture, BLUE, [{ x: 150, y: 150, width: 120, height: 60 }]), 'Render FillRectangles')
  mark('CLIENT_RENDER_FILL')
  await check_ok(shim, fd, buffer, read, render_solid_fill(major, green_source, GREEN), 'Render CreateSolidFill green')
  await check_ok(shim, fd, buffer, read, render_create_picture(major, green_picture, wid, 0), 'Render CreatePicture green')
  await check_ok(shim, fd, buffer, read,
    render_composite(major, PICT_OP_OVER, green_picture, 0, window_picture, 0, 0, 0, 0, 300, 120, 60, 40), 'Render Composite')
  mark('CLIENT_RENDER_COMPOSITE')
}

const prove_geometry = async (shim, fd, buffer, read, wid, gc) => {
  await check_ok(shim, fd, buffer, read, change_gc_values(gc, CW_FOREGROUND | CW_LINE_WIDTH, [WHITE, 3]), 'ChangeGC line')
  await check_ok(shim, fd, buffer, read, poly_line(wid, gc, [{ x: 40, y: 60 }, { x: 360, y: 180 }]), 'PolyLine')
  await check_ok(shim, fd, buffer, read, poly_segment(wid, gc, [{ x1: 40, y1: 190, x2: 360, y2: 190 }]), 'PolySegment')
  mark('CLIENT_GEOM')
}

const prove_pointer = async (shim, fd, buffer, read, root) => {
  const reply = await query(shim, fd, buffer, read, query_pointer(root), 'QueryPointer root')
  const x = i16(reply, 16)
  const y = i16(reply, 18)
  mark(`CLIENT_POINTER x=${x} y=${y}`)
}

const animate = async (shim, fd, buffer, gc, wid) => {
  mark(`CLIENT_ANIM_START frames=${ANIM_FRAMES}`)
  let previous = 0
  let beat = 0
  for (let step = 0; step < ANIM_FRAMES; step++) {
    const x = Math.round((step * (WINDOW_WIDTH - ANIM_SIZE)) / (ANIM_FRAMES - 1))
    const packets = [
      change_gc(gc, RED), fill_rectangle(wid, gc, previous, ANIM_Y, ANIM_SIZE, ANIM_SIZE),
      change_gc(gc, WHITE), fill_rectangle(wid, gc, x, ANIM_Y, ANIM_SIZE, ANIM_SIZE),
    ]
    for (const packet of packets) await send_all(shim, fd, buffer, packet)
    previous = x
    await new Promise((resolve) => setTimeout(resolve, ANIM_DELAY))
    beat += 1
    await mark(`CLIENT_ALIVE ${beat}`)
  }
  mark(`CLIENT_ANIM_END frames=${ANIM_FRAMES}`)
  return beat
}

const keep_alive = async (shim, fd, buffer, beat) => {
  let alive = beat
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, ALIVE_MS))
    await send_all(shim, fd, buffer, request(NO_OPERATION, 0, new Uint8Array(0)))
    alive += 1
    await mark(`CLIENT_ALIVE ${alive}`)
  }
}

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
  if (prefix[0] === 0) fail(`GetInputFocus ${error_detail(prefix)}`)
  if (prefix[0] !== 1) fail(`GetInputFocus reply byte 0 is ${prefix[0]}`)
  const extra = u32(prefix, 4) * 4
  if (extra > 0) await read(extra)

  const render_major = await prove_render(shim, fd, buffer, read)
  await prove_render_version(shim, fd, buffer, read, render_major)
  await prove_render_ops(shim, fd, buffer, read, render_major, setup, wid)
  await prove_geometry(shim, fd, buffer, read, wid, gc)
  await prove_pointer(shim, fd, buffer, read, setup.root)

  mark(`CLIENT_DREW window=${wid} gc=${gc} root=${setup.root} screen=${setup.width}x${setup.height}`)

  const beat = await animate(shim, fd, buffer, gc, wid)
  await keep_alive(shim, fd, buffer, beat)
}

// Awaiting main() is what keeps the engine's loop pinned: a floating promise
// lets jsrex observe an idle runtime between frames and exit 0 mid-session.
try {
  await main()
} catch (error) {
  await mark(`FAIL client ${error?.message ?? error}`)
  console.error(error?.stack ?? error)
  throw error
}
