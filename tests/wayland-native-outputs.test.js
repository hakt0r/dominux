// wayland-native-outputs — raw wire client checks per-head wl_output v4,
// zxdg_output_v1, surface enter/leave and output removal against the built
// libdominux-wl.so.1. Skips cleanly when the library or libwayland is absent.

import { assert, test } from 'test:runner'
import { dlopen, readMemory, writeMemory } from 'rt:ffi'
import { mkdir, remove } from 'rt:io'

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
const WL_MODE_CURRENT = 1
const WL_MODE_PREFERRED = 2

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

const decode_cstr = (bytes) => {
  const end = bytes.indexOf(0)
  return decoder.decode(end < 0 ? bytes : bytes.subarray(0, end))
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
      frames.push({
        object: view.getUint32(0, true),
        opcode: view.getUint32(4, true) & 0xffff,
        payload: pending.slice(8, size),
      })
      pending = pending.slice(size)
    }
  }
  const read = async () => {
    if (input === null) input = await libc.malloc.call(4096n)
    const got = Number(await libc.read.call(fd, input, 4096n))
    if (got <= 0) return
    const chunk = await readMemory(input, got)
    pending = concat([pending, chunk])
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
    if (input !== null) await libc.free.call(input)
    input = null
    return frames
  }
  return { frames, until }
}

const probed = await probe()

if (probed === null) {
  test.skip('wayland native output integration (libdominux-wl.so.1 or libwayland-server unavailable)', () => {})
} else {
  await test('native host exposes per-head outputs, xdg-output, enter/leave and removal', async () => {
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
    }
    const symbols = {
      start: await lib.symbol('dxwl_start', 'i32(str)'),
      stop: await lib.symbol('dxwl_stop', 'void()'),
      socket: await lib.symbol('dxwl_socket', 'ptr()'),
      dispatch: await lib.symbol('dxwl_dispatch', 'i32(i32)'),
      flush: await lib.symbol('dxwl_flush', 'i32()'),
      output_add: await lib.symbol('dxwl_output_add', 'i32(i32,i32,i32,i32,i32,i32,i32,i32)'),
      output_meta: await lib.symbol('dxwl_output_meta', 'i32(i32,str,str,str,str,i32,i32)'),
      output_logical: await lib.symbol('dxwl_output_logical', 'i32(i32,i32,i32,i32,i32)'),
      output_remove: await lib.symbol('dxwl_output_remove', 'i32(i32)'),
      output_enter: await lib.symbol('dxwl_output_enter', 'i32(i32,i32)'),
      output_leave: await lib.symbol('dxwl_output_leave', 'i32(i32,i32)'),
    }
    const runtime = `/tmp/dominux-wayland-outputs-${Date.now()}-${Math.floor(Math.random() * 100000)}`
    const socket_name = 'dominux-native-outputs'
    const socket_path = `${runtime}/${socket_name}`
    await mkdir(runtime)
    assert.equal(Number(await libc.setenv.call('XDG_RUNTIME_DIR', runtime, 1)), 0)
    assert.equal(Number(await symbols.start.call(socket_name)), 0)
    assert.equal(Number(await symbols.output_meta.call(0, 'DP-1', 'DP-1 desc', 'Dom', 'Panel', 600, 340)), 0)
    assert.equal(Number(await symbols.output_add.call(0, 1280, 720, 100, 200, 75000, 2, 0)), 0)
    assert.equal(Number(await symbols.output_logical.call(0, 50, 100, 640, 360)), 0)
    let client_fd = -1
    try {
      client_fd = Number(await libc.socket.call(AF_UNIX, SOCK_STREAM, 0))
      assert.ok(client_fd >= 0)
      const address = await libc.malloc.call(BigInt(SOCKADDR_UN_SIZE))
      const address_bytes = new Uint8Array(SOCKADDR_UN_SIZE)
      const address_view = new DataView(address_bytes.buffer)
      address_view.setUint16(0, AF_UNIX, true)
      address_bytes.set(encoder.encode(socket_path), SOCKADDR_UN_PATH)
      await writeMemory(address, address_bytes)
      assert.equal(Number(await libc.connect.call(client_fd, address, 2 + socket_path.length + 1)), 0)
      await libc.free.call(address)
      await libc.sleep_us.call(20000)
      const reader = create_reader(symbols, libc, client_fd)

      await write_bytes(libc, client_fd, request(1, 1, u32(2)))
      await reader.until((frames) => {
        const names = frames.filter((frame) => frame.object === 2 && frame.opcode === 0)
          .map((frame) => read_string(frame.payload, 4).value)
        return names.includes('wl_output') && names.includes('zxdg_output_manager_v1') &&
          names.includes('wl_compositor')
      })
      const globals = new Map()
      for (const frame of reader.frames.filter((entry) => entry.object === 2 && entry.opcode === 0)) {
        const name = new DataView(frame.payload.buffer, frame.payload.byteOffset, 4).getUint32(0, true)
        const iface = read_string(frame.payload, 4)
        const version = new DataView(frame.payload.buffer, frame.payload.byteOffset, frame.payload.byteLength)
          .getUint32(iface.next, true)
        globals.set(iface.value, { name, version })
      }
      assert.equal(globals.get('wl_output').version, 4)
      assert.equal(globals.get('zxdg_output_manager_v1').version, 3)
      const output_name = globals.get('wl_output').name
      const manager_name = globals.get('zxdg_output_manager_v1').name
      const compositor_name = globals.get('wl_compositor').name

      const bind = (name, iface, version, id) => request(2, 0, u32(name), text(iface), u32(version), u32(id))
      await write_bytes(
        libc,
        client_fd,
        concat([
          bind(output_name, 'wl_output', 4, 3),
          bind(manager_name, 'zxdg_output_manager_v1', 3, 4),
          bind(compositor_name, 'wl_compositor', 6, 5),
        ]),
      )
      await reader.until((frames) => frames.some((frame) => frame.object === 3 && frame.opcode === 2))
      const output_frames = reader.frames.filter((frame) => frame.object === 3)
      const geometry = output_frames.find((frame) => frame.opcode === 0)
      const geometry_view = new DataView(
        geometry.payload.buffer,
        geometry.payload.byteOffset,
        geometry.payload.byteLength,
      )
      const make = read_string(geometry.payload, 20)
      const model = read_string(geometry.payload, make.next)
      const transform = new DataView(geometry.payload.buffer, geometry.payload.byteOffset, geometry.payload.byteLength)
        .getInt32(model.next, true)
      assert.deepEqual([
        geometry_view.getInt32(0, true),
        geometry_view.getInt32(4, true),
        geometry_view.getInt32(8, true),
        geometry_view.getInt32(12, true),
      ], [100, 200, 600, 340])
      assert.equal(make.value, 'Dom')
      assert.equal(model.value, 'Panel')
      assert.equal(transform, 0)
      const mode = output_frames.find((frame) => frame.opcode === 1)
      const mode_view = new DataView(mode.payload.buffer, mode.payload.byteOffset, mode.payload.byteLength)
      assert.equal(mode_view.getUint32(0, true), WL_MODE_CURRENT | WL_MODE_PREFERRED)
      assert.deepEqual([
        mode_view.getInt32(4, true),
        mode_view.getInt32(8, true),
        mode_view.getInt32(12, true),
      ], [1280, 720, 75000])
      const scale = output_frames.find((frame) => frame.opcode === 3)
      assert.equal(new DataView(scale.payload.buffer, scale.payload.byteOffset, 4).getInt32(0, true), 2)
      const name_event = output_frames.find((frame) => frame.opcode === 4)
      assert.equal(read_string(name_event.payload, 0).value, 'DP-1')
      const desc_event = output_frames.find((frame) => frame.opcode === 5)
      assert.equal(read_string(desc_event.payload, 0).value, 'DP-1 desc')

      await write_bytes(libc, client_fd, request(4, 1, u32(6), u32(3)))
      await reader.until((frames) => frames.some((frame) => frame.object === 6 && frame.opcode === 4))
      const xdg_frames = reader.frames.filter((frame) => frame.object === 6)
      const position = xdg_frames.find((frame) => frame.opcode === 0)
      const pos_view = new DataView(position.payload.buffer, position.payload.byteOffset, 8)
      assert.deepEqual([pos_view.getInt32(0, true), pos_view.getInt32(4, true)], [50, 100])
      const logical_size = xdg_frames.find((frame) => frame.opcode === 1)
      const size_view = new DataView(logical_size.payload.buffer, logical_size.payload.byteOffset, 8)
      assert.deepEqual([size_view.getInt32(0, true), size_view.getInt32(4, true)], [640, 360])
      const xdg_name = xdg_frames.find((frame) => frame.opcode === 3)
      assert.equal(read_string(xdg_name.payload, 0).value, 'DP-1')

      assert.equal(Number(await symbols.output_logical.call(0, 60, 70, 650, 370)), 0)
      await reader.until((frames) => frames.filter((frame) => frame.object === 6 && frame.opcode === 1).length === 2)
      const updates = reader.frames.filter((frame) => frame.object === 6)
      const last_pos = updates.filter((frame) => frame.opcode === 0).at(-1)
      const last_view = new DataView(last_pos.payload.buffer, last_pos.payload.byteOffset, 8)
      assert.deepEqual([last_view.getInt32(0, true), last_view.getInt32(4, true)], [60, 70])
      assert.ok(
        reader.frames.some((frame) => frame.object === 3 && frame.opcode === 2),
        'wl_output.done follows the xdg-output update',
      )

      await write_bytes(libc, client_fd, request(5, 0, u32(7)))
      await symbols.dispatch.call(0)
      assert.equal(Number(await symbols.output_enter.call(1, 0)), 0)
      await reader.until((frames) => frames.some((frame) => frame.object === 7 && frame.opcode === 0))
      const enter = reader.frames.find((frame) => frame.object === 7 && frame.opcode === 0)
      assert.equal(new DataView(enter.payload.buffer, enter.payload.byteOffset, 4).getUint32(0, true), 3)
      const preferred = reader.frames.find((frame) => frame.object === 7 && frame.opcode === 2)
      assert.equal(new DataView(preferred.payload.buffer, preferred.payload.byteOffset, 4).getInt32(0, true), 2)

      assert.equal(Number(await symbols.output_leave.call(1, 0)), 0)
      await reader.until((frames) => frames.some((frame) => frame.object === 7 && frame.opcode === 1))
      assert.ok(reader.frames.some((frame) => frame.object === 7 && frame.opcode === 1))

      assert.equal(Number(await symbols.output_enter.call(1, 0)), 0)
      assert.equal(Number(await symbols.output_remove.call(0)), 0)
      await reader.until((frames) => frames.some((frame) => frame.object === 2 && frame.opcode === 1))
      const removed = reader.frames.find((frame) => frame.object === 2 && frame.opcode === 1)
      assert.equal(new DataView(removed.payload.buffer, removed.payload.byteOffset, 4).getUint32(0, true), output_name)
      const leaves = reader.frames.filter((frame) => frame.object === 7 && frame.opcode === 1)
      assert.ok(leaves.length >= 2, 'the removed output leaves the entered surface')
    } finally {
      if (client_fd >= 0) await libc.close.call(client_fd)
      await symbols.stop.call()
      await libc.unsetenv.call('XDG_RUNTIME_DIR')
      await libcApi.close().catch(noop)
      await remove(runtime, { recursive: true }).catch(noop)
      await lib.close().catch(noop)
    }
  })
}
