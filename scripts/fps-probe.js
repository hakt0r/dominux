// fps-probe — drive a moving rectangle at the server and count the frames it
// actually presents, read back from the server's own DOMINUX_MARKER lines.
// The probe never assumes a refresh rate: the marker delta is the measurement.

import { dlopen, readMemory, writeMemory } from 'rt:ffi'
import { args } from 'rt:os'
import { env, readFile } from 'rt:io'

const BUFFER = 65536
const BLACK = 0x000000
const RED = 0xff0000
const CW_FOREGROUND = 0x0004
const SYNC_EVERY = 1
const MARKER = /DOMINUX_MARKER: (?:PRESENT|FLIP) /g

const OP = Object.freeze({
  create_window: 1,
  map_window: 8,
  get_input_focus: 43,
  create_gc: 55,
  change_gc: 56,
  poly_fill_rectangle: 70,
})

const noop = () => {}
const the_error = (error) => error
const as_empty = () => ''
const pad = (length) => (4 - (length & 3)) & 3
const u16 = (bytes, offset) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(offset, true)
const i16 = (bytes, offset) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt16(offset, true)
const u32 = (bytes, offset) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, true)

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

const u16b = (value) => {
  const bytes = new Uint8Array(2)
  new DataView(bytes.buffer).setUint16(0, value & 0xffff, true)
  return bytes
}

const i16b = (value) => {
  const bytes = new Uint8Array(2)
  new DataView(bytes.buffer).setInt16(0, value, true)
  return bytes
}

const u32b = (value) => {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setUint32(0, value >>> 0, true)
  return bytes
}

const load_shim = async () => {
  const lib = await dlopen('libdominux.so.1')
  const names = [
    ['dx_connect_unix', 'i32(str)', 'connect'],
    ['dx_alloc', 'ptr(i64)', 'alloc'],
    ['dx_free', 'void(ptr)', 'free'],
    ['dx_send', 'i64(i32, ptr, i64)', 'send'],
    ['dx_recv', 'i64(i32, ptr, i64)', 'recv'],
    ['dx_errno', 'i32()', 'errno'],
  ]
  const symbols = await Promise.all(names.map(([name, signature, key]) =>
    lib.symbol(name, signature).then((symbol) => [key, symbol])))
  return Object.fromEntries(symbols)
}

const socket_path = (display) => {
  if (display.includes('/')) return display
  const match = /^:(\d+)/.exec(display)
  return `/tmp/.X11-unix/X${match === null ? 0 : match[1]}`
}

const parse_args = (rest) => {
  const options = {
    display: env('DISPLAY') ?? ':0',
    log: env('DOMINUX_MARKER_LOG') ?? '/dev/console',
    seconds: 5,
    width: 320,
    height: 240,
    idle: false,
    full: false,
  }
  for (let index = 0; index < rest.length; index++) {
    const token = String(rest[index])
    if (token === '--display') options.display = String(rest[++index] ?? options.display)
    else if (token === '--log') options.log = String(rest[++index] ?? options.log)
    else if (token === '--seconds') options.seconds = Number(rest[++index] ?? options.seconds)
    else if (token === '--size') {
      const match = /^(\d+)x(\d+)$/.exec(String(rest[++index] ?? ''))
      if (match !== null) {
        options.width = Number(match[1])
        options.height = Number(match[2])
      }
    } else if (token === '--idle') options.idle = true
    else if (token === '--full') options.full = true
    else if (token.startsWith(':')) options.display = token
    else if (!token.startsWith('-')) options.log = token
  }
  return options
}

const connect = async (shim, path) => {
  const fd = await shim.connect.call(path)
  if (fd < 0) throw new Error(`fps-probe: connect(${path}) errno ${await shim.errno.call()}`)
  return fd
}

const make_reader = (shim, fd, buffer) => {
  let pending = new Uint8Array(0)
  const read = async (count) => {
    while (pending.length < count) {
      const got = Number(await shim.recv.call(fd, buffer, BUFFER))
      if (got <= 0) throw new Error('fps-probe: the server closed the connection')
      pending = concat([pending, await readMemory(buffer, got)])
    }
    const taken = pending.subarray(0, count)
    pending = pending.subarray(count)
    return taken
  }
  return read
}

const send_all = async (shim, fd, buffer, bytes) => {
  let sent = 0
  while (sent < bytes.length) {
    const chunk = bytes.subarray(sent)
    await writeMemory(buffer, chunk)
    const written = Number(await shim.send.call(fd, buffer, chunk.length))
    if (written <= 0) throw new Error(`fps-probe: send failed errno ${await shim.errno.call()}`)
    sent += written
  }
}

const request = (opcode, body) => {
  const bytes = new Uint8Array(4 + body.length + pad(body.length))
  const view = new DataView(bytes.buffer)
  view.setUint8(0, opcode)
  view.setUint16(2, bytes.length / 4, true)
  bytes.set(body, 4)
  return bytes
}

const setup_request = () => {
  const bytes = new Uint8Array(12)
  const view = new DataView(bytes.buffer)
  view.setUint8(0, 0x6c)
  view.setUint16(2, 11, true)
  return bytes
}

const read_setup = async (read) => {
  const prefix = await read(8)
  const words = u16(prefix, 6)
  return concat([prefix, await read(words * 4)])
}

const parse_setup = (reply) => {
  if (reply[0] !== 1) throw new Error(`fps-probe: setup refused (byte ${reply[0]})`)
  const vendor_length = u16(reply, 24)
  const after_vendor = 40 + vendor_length + pad(vendor_length)
  const screen = after_vendor + reply[29] * 8
  return {
    id_base: u32(reply, 12),
    root: u32(reply, screen),
    width: u16(reply, screen + 20),
    height: u16(reply, screen + 22),
  }
}

const create_window = (root, wid, width, height) =>
  request(OP.create_window, concat([
    u32b(wid), u32b(root), i16b(0), i16b(0), u16b(width), u16b(height), u16b(0), u16b(1), u32b(0), u32b(0),
  ]))

const map_window = (wid) => request(OP.map_window, u32b(wid))

const create_gc = (gc, drawable) => request(OP.create_gc, concat([u32b(gc), u32b(drawable), u32b(0)]))

const change_gc = (gc, pixel) => request(OP.change_gc, concat([u32b(gc), u32b(CW_FOREGROUND), u32b(pixel)]))

const fill_rectangle = (drawable, gc, x, y, width, height) =>
  request(OP.poly_fill_rectangle, concat([u32b(drawable), u32b(gc), i16b(x), i16b(y), u16b(width), u16b(height)]))

const sync = async (shim, fd, buffer, read) => {
  await send_all(shim, fd, buffer, request(OP.get_input_focus, new Uint8Array(0)))
  const header = await read(32)
  if (header[0] === 0) {
    const detail = `code=${header[1]} seq=${u16(header, 2)} value=${u32(header, 4)} major=${header[10]} minor=${u16(header, 8)}`
    throw new Error(`fps-probe: server rejected a request (${detail})`)
  }
  const extra = u32(header, 4) * 4
  if (extra > 0) await read(extra)
}

const count_markers = (text) => (text.match(MARKER) ?? []).length

const read_markers = (path) => readFile(path, { encoding: 'utf8' }).then(count_markers).catch(as_empty)

const sampler = (path, started) => {
  let last_markers = started.markers
  let last_time = started.time
  return async (now) => {
    const total = await read_markers(path)
    const elapsed = now - last_time
    const rate = elapsed > 0 ? ((total - last_markers) * 1000) / elapsed : 0
    last_markers = total
    last_time = now
    return { total, rate }
  }
}

const draw_frame = async (shim, fd, buffer, window, gc, x, previous, size, y) => {
  const background = await fill_rectangle(window, gc, previous, y, size, size)
  const foreground = await fill_rectangle(window, gc, x, y, size, size)
  await send_all(shim, fd, buffer, change_gc(gc, BLACK))
  await send_all(shim, fd, buffer, background)
  await send_all(shim, fd, buffer, change_gc(gc, RED))
  await send_all(shim, fd, buffer, foreground)
  return x
}

const run = async () => {
  const options = parse_args(args().slice(1))
  const path = socket_path(options.display)
  const shim = await load_shim()
  const fd = await connect(shim, path)
  const buffer = await shim.alloc.call(BUFFER)
  const read = make_reader(shim, fd, buffer)
  await send_all(shim, fd, buffer, setup_request())
  const setup = parse_setup(await read_setup(read))
  const window = setup.id_base | 1
  const gc = setup.id_base | 2
  const width = Math.min(options.width, setup.width)
  const height = Math.min(options.height, setup.height)
  const size = Math.max(16, Math.min(width, height) >> 3)
  const y = Math.max(0, (height - size) >> 1)
  await send_all(shim, fd, buffer, create_window(setup.root, window, width, height))
  await send_all(shim, fd, buffer, map_window(window))
  await send_all(shim, fd, buffer, create_gc(gc, window))
  await sync(shim, fd, buffer, read)

  const started = { markers: await read_markers(options.log), time: Date.now() }
  console.log(`FPSPROBE display=${options.display} log=${options.log} window=${width}x${height} idle=${options.idle} root=${setup.root} base=${setup.id_base} client=${window}`)
  const sample = sampler(options.log, started)
  const duration = Math.max(1, options.seconds)
  let previous = 0
  let frames = 0
  let next_sample = started.time + 1000
  let now = Date.now()
  while (now - started.time < duration * 1000) {
    if (!options.idle) {
      if (options.full) {
        await send_all(shim, fd, buffer, change_gc(gc, frames % 2 === 0 ? RED : BLACK))
        await send_all(shim, fd, buffer, fill_rectangle(window, gc, 0, 0, width, height))
      } else {
        const x = Math.round((frames % 120) * (width - size) / 119)
        previous = await draw_frame(shim, fd, buffer, window, gc, x, previous, size, y)
      }
      frames += 1
      if (frames % SYNC_EVERY === 0) await sync(shim, fd, buffer, read)
    } else {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    now = Date.now()
    if (now >= next_sample) {
      const measured = await sample(now)
      console.log(`FPSPROBE t=${Math.round((now - started.time) / 1000)} rate=${measured.rate.toFixed(1)} total=${measured.total}`)
      next_sample += 1000
    }
  }
  const measured = await sample(Date.now())
  const rate = measured.total - started.markers
  const seconds = Math.max(0.001, (Date.now() - started.time) / 1000)
  console.log(`FPSPROBE RESULT rate=${(rate / seconds).toFixed(1)} frames=${rate} seconds=${seconds.toFixed(2)} sent=${frames}`)
  await release(shim, buffer)
}

const release = async (shim, buffer) => {
  await Promise.resolve(shim.free.call(buffer)).catch(noop)
}

await run().catch((error) => {
  console.error(error?.stack ?? String(error))
  throw error
})
