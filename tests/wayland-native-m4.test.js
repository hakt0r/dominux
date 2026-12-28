// wayland-native-m4 — raw wire client checks pointer constraints, relative
// pointer, gestures, touch, dmabuf v5 feedback and the syncobj handshake.

import { test, assert } from 'test:runner'
import { dlopen, readMemory, writeMemory } from 'rt:ffi'
import { mkdir, remove } from 'rt:io'
import { load_shim } from '../src/backend/shim.js'

const the_null = () => null
const noop = () => {}
const CANDIDATES = Object.freeze([
  'native/libdominux-wl.so.1',
  'projects/dominux/native/libdominux-wl.so.1',
  '../native/libdominux-wl.so.1',
])
const AF_UNIX = 1
const SOCK_STREAM = 1
const POLLIN = 1
const SOCKADDR_UN_PATH = 2
const SOCKADDR_UN_SIZE = 110
const SOL_SOCKET = 1
const SCM_RIGHTS = 1
const O_RDWR = 2
const O_CREAT = 64
const encoder = new TextEncoder()
const decoder = new TextDecoder()

const open_native = async () => {
  for (const path of CANDIDATES) {
    const lib = await dlopen(path).catch(the_null)
    if (lib !== null) return { lib, path }
  }
  return null
}

const probe = async () => {
  const found = await open_native()
  if (found === null) return null
  const wayland = await dlopen('libwayland-server.so.0').catch(the_null)
  if (wayland === null) {
    await found.lib.close().catch(noop)
    return null
  }
  await wayland.close().catch(noop)
  return found
}

const poll_readable = async (libc, fd, timeout) => {
  const memory = await libc.malloc.call(8n)
  if (memory === null) return false
  const bytes = new Uint8Array(8)
  const view = new DataView(bytes.buffer)
  view.setInt32(0, fd, true)
  view.setInt16(4, POLLIN, true)
  await writeMemory(memory, bytes)
  const ready = Number(await libc.poll.call(memory, 1, timeout))
  const out = ready > 0 ? await readMemory(memory, 8) : null
  const revents = out === null ? 0 : new DataView(out.buffer, out.byteOffset, out.byteLength).getInt16(6, true)
  await libc.free.call(memory)
  return (revents & POLLIN) !== 0
}

const u32 = (value) => {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setUint32(0, value >>> 0, true)
  return bytes
}

const i32 = (value) => {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setInt32(0, value, true)
  return bytes
}

const text = (value) => {
  const bytes = encoder.encode(`${value}\0`)
  const pad = (4 - (bytes.length % 4)) % 4
  const out = new Uint8Array(4 + bytes.length + pad)
  new DataView(out.buffer).setUint32(0, bytes.length, true)
  out.set(bytes, 4)
  return out
}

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

const request = (object, opcode, ...payload) => {
  const body = concat(payload)
  const total = 8 + body.length
  const header = new Uint8Array(8)
  const view = new DataView(header.buffer)
  view.setUint32(0, object, true)
  view.setUint32(4, ((total << 16) | opcode) >>> 0, true)
  return concat([header, body])
}

const write_bytes = async (libc, fd, bytes) => {
  const memory = await libc.malloc.call(BigInt(bytes.length))
  await writeMemory(memory, bytes)
  const written = Number(await libc.write.call(fd, memory, BigInt(bytes.length)))
  await libc.free.call(memory)
  return written
}

const send_with_fd = async (libc, shim, fd, bytes, passed_fd) => {
  const data = await libc.malloc.call(BigInt(bytes.length))
  await writeMemory(data, bytes)
  const iov = await libc.malloc.call(16n)
  const control = await libc.malloc.call(24n)
  const header = await libc.malloc.call(56n)
  const iovBytes = new Uint8Array(16)
  const iovData = new DataView(iovBytes.buffer)
  iovData.setBigUint64(8, BigInt(bytes.length), true)
  await writeMemory(iov, iovBytes)
  await shim.poke_ptr(iov, 0, data)
  const controlBytes = new Uint8Array(24)
  const controlView = new DataView(controlBytes.buffer)
  controlView.setBigUint64(0, 20n, true)
  controlView.setInt32(8, SOL_SOCKET, true)
  controlView.setInt32(12, SCM_RIGHTS, true)
  controlView.setInt32(16, passed_fd, true)
  await writeMemory(control, controlBytes)
  const headerBytes = new Uint8Array(56)
  const headerView = new DataView(headerBytes.buffer)
  headerView.setBigUint64(24, 1n, true)
  headerView.setBigUint64(40, 24n, true)
  await writeMemory(header, headerBytes)
  await shim.poke_ptr(header, 16, iov)
  await shim.poke_ptr(header, 32, control)
  const sent = Number(await libc.sendmsg.call(fd, header, 0))
  if (sent < 0) {
    const errno_ptr = await libc.errno_loc.call()
    const errno = new DataView((await readMemory(errno_ptr, 4)).buffer).getInt32(0, true)
    throw new Error(`sendmsg failed errno=${errno}`)
  }
  await libc.free.call(data)
  await libc.free.call(iov)
  await libc.free.call(control)
  await libc.free.call(header)
  return sent
}

const read_string = (payload, offset) => {
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
  const length = view.getUint32(offset, true)
  const raw = payload.subarray(offset + 4, offset + 4 + Math.max(0, length - 1))
  return { value: decoder.decode(raw), next: offset + 4 + ((length + 3) & ~3) }
}

const create_reader = (symbols, libc, fd) => {
  const frames = []
  let pending = new Uint8Array(0)
  let input = null
  const parse = () => {
    while (pending.length >= 8) {
      const view = new DataView(pending.buffer, pending.byteOffset, pending.byteLength)
      const size = view.getUint32(4, true) >>> 16
      if (size < 8 || pending.length < size) break
      frames.push({ object: view.getUint32(0, true), opcode: view.getUint32(4, true) & 0xffff, payload: pending.slice(8, size) })
      pending = pending.slice(size)
    }
  }
  const read = async () => {
    if (input === null) input = await libc.malloc.call(8192n)
    const got = Number(await libc.read.call(fd, input, 8192n))
    if (got <= 0) return
    pending = concat([pending, await readMemory(input, got)])
    parse()
  }
  const until = async (predicate, timeoutMs = 1500) => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      await symbols.dispatch.call(0)
      await symbols.flush.call()
      if (await poll_readable(libc, fd, 10)) await read()
      else await libc.sleep_us.call(2000)
      if (predicate(frames)) break
    }
    return frames
  }
  const close = async () => {
    if (input !== null) await libc.free.call(input)
    input = null
  }
  return { frames, until, close }
}

const probed = await probe()

if (probed === null) {
  test.skip('wayland native M4 integration (libdominux-wl.so.1 or libwayland-server unavailable)', () => {})
} else {
  await test('native host serves constraints, relative pointer, gestures, touch, dmabuf v5 and syncobj', async () => {
    const { lib } = probed
    const libcApi = await dlopen('libc.so.6')
    const libc = {
      malloc: await libcApi.symbol('malloc', 'ptr(i64)'),
      free: await libcApi.symbol('free', 'void(ptr)'),
      setenv: await libcApi.symbol('setenv', 'i32(str,str,i32)'),
      unsetenv: await libcApi.symbol('unsetenv', 'i32(str)'),
      sleep_us: await libcApi.symbol('usleep', 'i32(i32)'),
      socket: await libcApi.symbol('socket', 'i32(i32,i32,i32)'),
      connect: await libcApi.symbol('connect', 'i32(i32,ptr,i32)'),
      write: await libcApi.symbol('write', 'i64(i32,ptr,i64)'),
      read: await libcApi.symbol('read', 'i64(i32,ptr,i64)'),
      close: await libcApi.symbol('close', 'i32(i32)'),
      poll: await libcApi.symbol('poll', 'i32(ptr,i32,i32)'),
      open: await libcApi.symbol('open', 'i32(str,i32,i32)'),
      sendmsg: await libcApi.symbol('sendmsg', 'i64(i32,ptr,i32)'),
      errno_loc: await libcApi.symbol('__errno_location', 'ptr()'),
    }
    const symbols = {
      start: await lib.symbol('dxwl_start', 'i32(str)'),
      stop: await lib.symbol('dxwl_stop', 'void()'),
      dispatch: await lib.symbol('dxwl_dispatch', 'i32(i32)'),
      flush: await lib.symbol('dxwl_flush', 'i32()'),
      pointer_enter: await lib.symbol('dxwl_pointer_enter', 'i32(i32,i32,i32,i32)'),
      pointer_leave: await lib.symbol('dxwl_pointer_leave', 'i32(i32,i32)'),
      constraint_activate: await lib.symbol('dxwl_pointer_constraint_activate', 'i32(i32,i32)'),
      relative: await lib.symbol('dxwl_relative_motion', 'i32(i32,i32,i32,i32,i32,i32)'),
      swipe_begin: await lib.symbol('dxwl_gesture_swipe_begin', 'i32(i32,i32,i32)'),
      swipe_update: await lib.symbol('dxwl_gesture_swipe_update', 'i32(i32,i32,i32,i32)'),
      swipe_end: await lib.symbol('dxwl_gesture_swipe_end', 'i32(i32,i32,i32)'),
      pinch_begin: await lib.symbol('dxwl_gesture_pinch_begin', 'i32(i32,i32,i32)'),
      pinch_update: await lib.symbol('dxwl_gesture_pinch_update', 'i32(i32,i32,i32,i32,i32,i32)'),
      pinch_end: await lib.symbol('dxwl_gesture_pinch_end', 'i32(i32,i32,i32)'),
      hold_begin: await lib.symbol('dxwl_gesture_hold_begin', 'i32(i32,i32,i32)'),
      hold_end: await lib.symbol('dxwl_gesture_hold_end', 'i32(i32,i32,i32)'),
      touch_down: await lib.symbol('dxwl_touch_down', 'i32(i32,i32,i32,i32,i32,i32)'),
      touch_motion: await lib.symbol('dxwl_touch_motion', 'i32(i32,i32,i32,i32,i32)'),
      touch_up: await lib.symbol('dxwl_touch_up', 'i32(i32,i32,i32)'),
      touch_frame: await lib.symbol('dxwl_touch_frame', 'i32(i32)'),
      touch_cancel: await lib.symbol('dxwl_touch_cancel', 'i32(i32)'),
      seat_caps: await lib.symbol('dxwl_seat_capabilities', 'i32(i32,i32)'),
      dmabuf_device: await lib.symbol('dxwl_dmabuf_device', 'i32(i32,i32)'),
      dmabuf_reset: await lib.symbol('dxwl_dmabuf_reset', 'i32()'),
      syncobj_device: await lib.symbol('dxwl_syncobj_device', 'i32(i32)'),
    }
    const shim = await load_shim()
    const runtime = `/tmp/dominux-wayland-m4-${Date.now()}-${Math.floor(Math.random() * 100000)}`
    const socket_name = 'dominux-native-m4'
    const socket_path = `${runtime}/${socket_name}`
    await mkdir(runtime)
    assert.equal(Number(await libc.setenv.call('XDG_RUNTIME_DIR', runtime, 1)), 0)
    assert.equal(Number(await symbols.start.call(socket_name)), 0)
    assert.equal(Number(await symbols.dmabuf_device.call(1, 2)), 0)
    assert.equal(Number(await symbols.syncobj_device.call(-1)), 0)
    let client_fd = -1
    let reader = null
    let timeline_fd = -1
    try {
      client_fd = Number(await libc.socket.call(AF_UNIX, SOCK_STREAM, 0))
      assert.ok(client_fd >= 0)
      const address = await libc.malloc.call(BigInt(SOCKADDR_UN_SIZE))
      const address_bytes = new Uint8Array(SOCKADDR_UN_SIZE)
      new DataView(address_bytes.buffer).setUint16(0, AF_UNIX, true)
      address_bytes.set(encoder.encode(socket_path), SOCKADDR_UN_PATH)
      await writeMemory(address, address_bytes)
      assert.equal(Number(await libc.connect.call(client_fd, address, 2 + socket_path.length + 1)), 0)
      await libc.free.call(address)
      await libc.sleep_us.call(20000)
      reader = create_reader(symbols, libc, client_fd)

      await write_bytes(libc, client_fd, request(1, 1, u32(2)))
      const wanted = [
        'zwp_pointer_constraints_v1', 'zwp_relative_pointer_manager_v1',
        'zwp_pointer_gestures_v1', 'wp_linux_drm_syncobj_manager_v1',
        'zwp_linux_dmabuf_v1', 'wl_compositor', 'wl_seat',
      ]
      await reader.until((frames) => {
        const names = frames.filter((frame) => frame.object === 2 && frame.opcode === 0)
          .map((frame) => read_string(frame.payload, 4).value)
        return wanted.every((name) => names.includes(name))
      })
      const globals = new Map()
      for (const frame of reader.frames.filter((entry) => entry.object === 2 && entry.opcode === 0)) {
        const name = new DataView(frame.payload.buffer, frame.payload.byteOffset, 4).getUint32(0, true)
        const iface = read_string(frame.payload, 4)
        const version = new DataView(frame.payload.buffer, frame.payload.byteOffset, frame.payload.byteLength)
          .getUint32(iface.next, true)
        globals.set(iface.value, { name, version })
      }
      assert.equal(globals.get('zwp_pointer_constraints_v1').version, 1)
      assert.equal(globals.get('zwp_relative_pointer_manager_v1').version, 1)
      assert.equal(globals.get('zwp_pointer_gestures_v1').version, 3)
      assert.equal(globals.get('wp_linux_drm_syncobj_manager_v1').version, 1)
      assert.equal(globals.get('zwp_linux_dmabuf_v1').version, 5)

      const bind = (name, iface, version, id) => request(2, 0, u32(name), text(iface), u32(version), u32(id))
      await write_bytes(libc, client_fd, concat([
        bind(globals.get('wl_compositor').name, 'wl_compositor', 6, 3),
        bind(globals.get('wl_seat').name, 'wl_seat', 5, 4),
        bind(globals.get('zwp_pointer_constraints_v1').name, 'zwp_pointer_constraints_v1', 1, 5),
        bind(globals.get('zwp_relative_pointer_manager_v1').name, 'zwp_relative_pointer_manager_v1', 1, 6),
        bind(globals.get('zwp_pointer_gestures_v1').name, 'zwp_pointer_gestures_v1', 3, 7),
        bind(globals.get('zwp_linux_dmabuf_v1').name, 'zwp_linux_dmabuf_v1', 5, 8),
        bind(globals.get('wp_linux_drm_syncobj_manager_v1').name, 'wp_linux_drm_syncobj_manager_v1', 1, 9),
        request(3, 0, u32(10)),
        request(4, 0, u32(11)),
        request(4, 2, u32(12)),
        request(5, 1, u32(13), u32(10), u32(11), u32(0), u32(2)),
        request(6, 1, u32(14), u32(11)),
        request(7, 0, u32(15), u32(11)),
        request(7, 1, u32(16), u32(11)),
        request(7, 3, u32(17), u32(11)),
        request(8, 2, u32(18)),
        request(9, 1, u32(19), u32(10)),
      ]))
      await reader.until((frames) => frames.some((frame) => frame.object === 4 && frame.opcode === 0))
      const caps = reader.frames.find((frame) => frame.object === 4 && frame.opcode === 0)
      assert.equal(new DataView(caps.payload.buffer, caps.payload.byteOffset, 4).getUint32(0, true), 7)

      await reader.until((frames) => frames.some((frame) => frame.object === 18 && frame.opcode === 0))
      const feedback = reader.frames.filter((frame) => frame.object === 18)
      assert.equal(feedback[0].opcode, 1, 'feedback starts with format_table')
      const table_size = new DataView(feedback[0].payload.buffer, feedback[0].payload.byteOffset, 4)
        .getUint32(0, true)
      assert.ok(table_size >= 16 * 2 && table_size % 16 === 0)
      const main_device = feedback.find((frame) => frame.opcode === 2)
      const device_view = new DataView(main_device.payload.buffer, main_device.payload.byteOffset,
        main_device.payload.byteLength)
      assert.equal(device_view.getUint32(0, true), 8, 'main_device is one dev_t')
      assert.equal(device_view.getBigUint64(4, true), 258n, 'major 1/minor 2 encoded')
      const flags = feedback.filter((frame) => frame.opcode === 6)
        .map((frame) => new DataView(frame.payload.buffer, frame.payload.byteOffset, 4).getUint32(0, true))
      assert.deepEqual(flags, [1, 0], 'scanout tranche then fallback tranche')
      const tranche_formats = feedback.filter((frame) => frame.opcode === 5)
      assert.ok(tranche_formats.length >= 2)
      for (const frame of tranche_formats) {
        const length = new DataView(frame.payload.buffer, frame.payload.byteOffset, 4).getUint32(0, true)
        assert.ok(length > 0 && length % 2 === 0)
      }

      assert.equal(Number(await symbols.touch_down.call(1, 1, 100, 0, 10, 20)), 0)
      await reader.until((frames) => frames.some((frame) => frame.object === 12 && frame.opcode === 0))
      const down = reader.frames.find((frame) => frame.object === 12 && frame.opcode === 0)
      const down_view = new DataView(down.payload.buffer, down.payload.byteOffset, 24)
      assert.equal(down_view.getUint32(4, true), 100)
      assert.equal(down_view.getUint32(8, true), 10, 'touch down names the client surface id')
      assert.equal(down_view.getInt32(12, true), 0)
      assert.equal(down_view.getInt32(16, true), 10 * 256)
      assert.equal(down_view.getInt32(20, true), 20 * 256)
      assert.equal(Number(await symbols.touch_motion.call(1, 110, 0, 15, 25)), 0)
      assert.equal(Number(await symbols.touch_up.call(1, 120, 0)), 0)
      assert.equal(Number(await symbols.touch_frame.call(1)), 0)
      await reader.until((frames) => frames.filter((frame) => frame.object === 12).length >= 5)
      const touch_frames = reader.frames.filter((frame) => frame.object === 12)
      assert.deepEqual(touch_frames.slice(0, 4).map((frame) => frame.opcode).slice(1), [2, 1, 3])
      assert.equal(Number(await symbols.touch_down.call(1, 1, 130, 1, 30, 40)), 0)
      assert.equal(Number(await symbols.touch_cancel.call(1)), 0)
      await reader.until((frames) => frames.some((frame) => frame.object === 12 && frame.opcode === 4))

      assert.equal(Number(await symbols.seat_caps.call(1, 3)), 0)
      await reader.until((frames) => frames.filter((frame) => frame.object === 4 && frame.opcode === 0).length >= 2)
      const last_caps = reader.frames.filter((frame) => frame.object === 4 && frame.opcode === 0).at(-1)
      assert.equal(new DataView(last_caps.payload.buffer, last_caps.payload.byteOffset, 4).getUint32(0, true), 3)

      assert.equal(Number(await symbols.constraint_activate.call(1, 1)), 0)
      await reader.until((frames) => frames.some((frame) => frame.object === 13 && frame.opcode === 0))
      assert.equal(Number(await symbols.constraint_activate.call(1, 0)), 0)
      await reader.until((frames) => frames.some((frame) => frame.object === 13 && frame.opcode === 1))
      assert.equal(Number(await symbols.constraint_activate.call(1, 1)), 0)
      await reader.until((frames) => frames.filter((frame) => frame.object === 13 && frame.opcode === 0).length >= 2)

      assert.equal(Number(await symbols.pointer_enter.call(1, 1, 4, 5)), 0)
      assert.equal(Number(await symbols.relative.call(1, 100, 256, -512, 128, -256)), 0)
      await reader.until((frames) => frames.some((frame) => frame.object === 14 && frame.opcode === 0))
      const relative = reader.frames.find((frame) => frame.object === 14 && frame.opcode === 0)
      const relative_view = new DataView(relative.payload.buffer, relative.payload.byteOffset, 24)
      assert.equal(relative_view.getUint32(0, true), 0)
      assert.equal(relative_view.getUint32(4, true), 100000)
      assert.deepEqual([0, 4, 8, 12].map((offset) => relative_view.getInt32(4 + offset, true)), [100000, 256, -512, 128])
      assert.equal(relative_view.getInt32(20, true), -256)

      assert.equal(Number(await symbols.swipe_begin.call(1, 10, 3)), 0)
      assert.equal(Number(await symbols.swipe_update.call(1, 11, 256, 128)), 0)
      assert.equal(Number(await symbols.swipe_end.call(1, 12, 0)), 0)
      await reader.until((frames) => frames.filter((frame) => frame.object === 15).length >= 3)
      const swipe = reader.frames.filter((frame) => frame.object === 15)
      assert.deepEqual(swipe.slice(0, 3).map((frame) => frame.opcode), [0, 1, 2])
      const swipe_begin = new DataView(swipe[0].payload.buffer, swipe[0].payload.byteOffset, 16)
      assert.equal(swipe_begin.getUint32(4, true), 10)
      assert.equal(swipe_begin.getUint32(8, true), 10)
      assert.equal(swipe_begin.getUint32(12, true), 3)
      assert.equal(Number(await symbols.pinch_begin.call(1, 20, 2)), 0)
      assert.equal(Number(await symbols.pinch_update.call(1, 21, 64, -32, 512, 256)), 0)
      assert.equal(Number(await symbols.pinch_end.call(1, 22, 0)), 0)
      await reader.until((frames) => frames.filter((frame) => frame.object === 16).length >= 3)
      const pinch = reader.frames.filter((frame) => frame.object === 16)
      assert.deepEqual(pinch.slice(0, 3).map((frame) => frame.opcode), [0, 1, 2])
      const pinch_update = new DataView(pinch[1].payload.buffer, pinch[1].payload.byteOffset, 20)
      assert.deepEqual([0, 4, 8, 12].map((offset) => pinch_update.getInt32(offset, true)), [21, 64, -32, 512])
      assert.equal(Number(await symbols.hold_begin.call(1, 30, 4)), 0)
      assert.equal(Number(await symbols.hold_end.call(1, 31, 0)), 0)
      await reader.until((frames) => frames.filter((frame) => frame.object === 17).length >= 2)
      const hold = reader.frames.filter((frame) => frame.object === 17)
      assert.deepEqual(hold.slice(0, 2).map((frame) => frame.opcode), [0, 1])
      assert.equal(Number(await symbols.pointer_leave.call(1, 1)), 0)

      timeline_fd = Number(await libc.open.call(`${runtime}/timeline`, O_RDWR | O_CREAT, 384))
      assert.ok(timeline_fd >= 0)
      const timeline_request = request(9, 2, u32(20))
      const sent = await send_with_fd(libc, shim, client_fd, timeline_request, timeline_fd)
      assert.equal(sent, timeline_request.length)
      await write_bytes(libc, client_fd, concat([
        request(20, 0),
        request(19, 0),
        request(1, 0, u32(21)),
      ]))
      await reader.until((frames) => frames.some((frame) => frame.object === 21 && frame.opcode === 0))
      assert.ok(reader.frames.some((frame) => frame.object === 21 && frame.opcode === 0),
        'the syncobj handshake kept the client alive')
    } finally {
      if (reader !== null) await reader.close().catch(noop)
      if (timeline_fd >= 0) await libc.close.call(timeline_fd)
      if (client_fd >= 0) await libc.close.call(client_fd)
      await symbols.stop.call()
      await libc.unsetenv.call('XDG_RUNTIME_DIR')
      await libcApi.close().catch(noop)
      await remove(runtime, { recursive: true }).catch(noop)
      await lib.close().catch(noop)
    }
  })
}
