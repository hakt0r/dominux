// wayland-native-m5 — raw wire client checks primary selection, drag, cursor
// shape, capture, layer shell and screencopy globals, events and commands.

import { test, assert } from 'test:runner'
import { dlopen, readMemory, writeMemory } from 'rt:ffi'
import { mkdir, remove } from 'rt:io'
import { load_shim } from '../src/backend/shim.js'
import { EVENT_BYTES, EVENT_TYPES, parse_event } from '../src/wayland/events.js'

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
  new DataView(iovBytes.buffer).setBigUint64(8, BigInt(bytes.length), true)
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

const payload_u32 = (payload, offset) =>
  new DataView(payload.buffer, payload.byteOffset, payload.byteLength).getUint32(offset, true)

const payload_i32 = (payload, offset) =>
  new DataView(payload.buffer, payload.byteOffset, payload.byteLength).getInt32(offset, true)

const create_reader = (libc, fd) => {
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
    if (input === null) input = await libc.malloc.call(16384n)
    const got = Number(await libc.read.call(fd, input, 16384n))
    if (got <= 0) return
    pending = concat([pending, await readMemory(input, got)])
    parse()
  }
  const close = async () => {
    if (input !== null) await libc.free.call(input)
    input = null
  }
  return { frames, read, close }
}

const probed = await probe()

if (probed === null) {
  test.skip('wayland native M5 integration (libdominux-wl.so.1 or libwayland-server unavailable)', () => {})
} else {
  await test('native host serves primary selection, drag, cursor shape, capture, layer and screencopy', async () => {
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
      ftruncate: await libcApi.symbol('ftruncate', 'i32(i32,i64)'),
      lseek: await libcApi.symbol('lseek', 'i64(i32,i64,i32)'),
      sendmsg: await libcApi.symbol('sendmsg', 'i64(i32,ptr,i32)'),
    }
    const symbols = {
      start: await lib.symbol('dxwl_start', 'i32(str)'),
      stop: await lib.symbol('dxwl_stop', 'void()'),
      dispatch: await lib.symbol('dxwl_dispatch', 'i32(i32)'),
      flush: await lib.symbol('dxwl_flush', 'i32()'),
      subscribe: await lib.symbol('dxwl_subscribe', 'i32(ptr,ptr)'),
      ack: await lib.symbol('dxwl_event_ack', 'i32(i32)'),
      pointer_enter: await lib.symbol('dxwl_pointer_enter', 'i32(i32,i32,i32,i32)'),
      pointer_motion: await lib.symbol('dxwl_pointer_motion', 'i32(i32,i32,i32,i32)'),
      pointer_button: await lib.symbol('dxwl_pointer_button', 'i32(i32,i32,i32,i32)'),
      pointer_leave: await lib.symbol('dxwl_pointer_leave', 'i32(i32,i32)'),
      primary_read: await lib.symbol('dxwl_primary_read', 'i32(i32,str)'),
      primary_source: await lib.symbol('dxwl_primary_source', 'i32(i32,str)'),
      primary_supply_begin: await lib.symbol('dxwl_primary_supply_begin', 'i32(i32)'),
      primary_supply_chunk: await lib.symbol('dxwl_primary_supply_chunk', 'i32(i32,ptr,i32)'),
      primary_supply_end: await lib.symbol('dxwl_primary_supply_end', 'i32(i32)'),
      primary_pump: await lib.symbol('dxwl_primary_pump', 'i32()'),
      primary_source_destroy: await lib.symbol('dxwl_primary_source_destroy', 'i32(i32)'),
      dnd_source_action: await lib.symbol('dxwl_dnd_source_action', 'i32(i32,i32)'),
      dnd_drop_performed: await lib.symbol('dxwl_dnd_drop_performed', 'i32(i32)'),
      dnd_finished: await lib.symbol('dxwl_dnd_finished', 'i32(i32,i32)'),
      dnd_target_begin: await lib.symbol('dxwl_dnd_target_begin', 'i32(i32,i32,str)'),
      dnd_target_enter: await lib.symbol('dxwl_dnd_target_enter', 'i32(i32,i32,i32,i32)'),
      dnd_target_leave: await lib.symbol('dxwl_dnd_target_leave', 'i32(i32)'),
      capture_session_configure: await lib.symbol('dxwl_capture_session_configure', 'i32(i32,i32,i32,i32)'),
      capture_write: await lib.symbol('dxwl_capture_write', 'i32(i32,i32,ptr,i32,i32,i32)'),
      capture_damage: await lib.symbol('dxwl_capture_damage', 'i32(i32,i32,i32,i32,i32)'),
      capture_ready: await lib.symbol('dxwl_capture_ready', 'i32(i32,i32)'),
      capture_failed: await lib.symbol('dxwl_capture_failed', 'i32(i32,i32)'),
      screencopy_buffer: await lib.symbol('dxwl_screencopy_buffer', 'i32(i32,i32,i32,i32,i32)'),
      screencopy_write: await lib.symbol('dxwl_screencopy_write', 'i32(i32,i32,ptr,i32,i32,i32)'),
      screencopy_damage: await lib.symbol('dxwl_screencopy_damage', 'i32(i32,i32,i32,i32,i32)'),
      screencopy_ready: await lib.symbol('dxwl_screencopy_ready', 'i32(i32)'),
      screencopy_failed: await lib.symbol('dxwl_screencopy_failed', 'i32(i32)'),
      layer_configure: await lib.symbol('dxwl_layer_configure', 'i32(i32,i32,i32)'),
    }
    const shim = await load_shim()
    const runtime = `/tmp/dominux-wayland-m5-${Date.now()}-${Math.floor(Math.random() * 100000)}`
    const socket_name = 'dominux-native-m5'
    const socket_path = `${runtime}/${socket_name}`
    await mkdir(runtime)
    assert.equal(Number(await libc.setenv.call('XDG_RUNTIME_DIR', runtime, 1)), 0)
    assert.equal(Number(await symbols.start.call(socket_name)), 0)

    const events = []
    const pendingEvents = []
    const sink = await lib.callback('void(ptr,ptr)', (_user, eventPtr) => {
      pendingEvents.push(readMemory(eventPtr, EVENT_BYTES).then(parse_event, the_null))
    })
    const user = await libc.malloc.call(8n)
    assert.equal(Number(await symbols.subscribe.call(sink, user)), 0)
    const drain_events = async () => {
      const batch = pendingEvents.splice(0)
      if (batch.length === 0) return
      const parsed = await Promise.all(batch)
      for (const event of parsed) if (event !== null) events.push(event)
      await symbols.ack.call(batch.length)
    }

    const CLIENT = Object.freeze({
      surface: 14, device: 15, dragSource: 16, pointer: 17, cursorDevice: 18,
      primarySource: 19, primaryDevice: 20, captureSource: 21, session: 22,
      pool: 23, buffer: 24, frame: 25, frame2: 26, layer: 27,
      screencopyFrame: 28, screencopyFrame2: 29,
    })
    let client_fd = -1
    let reader = null
    let buffer_fd = -1
    let pipe_fd = -1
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
      reader = create_reader(libc, client_fd)
      const check_event = async (predicate, label, timeoutMs = 2000) => {
        const deadline = Date.now() + timeoutMs
        while (Date.now() < deadline) {
          await symbols.dispatch.call(0)
          await symbols.flush.call()
          await drain_events()
          const found = events.find(predicate)
          if (found !== undefined) return found
          await libc.sleep_us.call(3000)
        }
        throw new Error(`missing event: ${label}`)
      }
      const check_wire = async (predicate, label, timeoutMs = 2000) => {
        const deadline = Date.now() + timeoutMs
        while (Date.now() < deadline) {
          await symbols.dispatch.call(0)
          await symbols.flush.call()
          if (await poll_readable(libc, client_fd, 10)) await reader.read()
          const found = reader.frames.find(predicate)
          if (found !== undefined) return found
          await libc.sleep_us.call(3000)
        }
        throw new Error(`missing wire frame: ${label}`)
      }
      const send = async (...requests) => write_bytes(libc, client_fd, concat(requests))
      const pump_wire = async (count = 1) => {
        for (let index = 0; index < count; index++) {
          await symbols.dispatch.call(0)
          await symbols.flush.call()
          if (await poll_readable(libc, client_fd, 10)) await reader.read()
        }
      }

      await send(request(1, 1, u32(2)))
      await pump_wire()
      await pump_wire()
      const globals = new Map()
      for (const frame of reader.frames.filter((entry) => entry.object === 2 && entry.opcode === 0)) {
        const name = payload_u32(frame.payload, 0)
        const iface = read_string(frame.payload, 4)
        const version = payload_u32(frame.payload, iface.next)
        globals.set(iface.value, { name, version })
      }
      const wanted = [
        'zwp_primary_selection_device_manager_v1', 'gtk_primary_selection_device_manager',
        'wp_cursor_shape_manager_v1', 'ext_output_image_capture_source_manager_v1',
        'ext_foreign_toplevel_image_capture_source_manager_v1', 'ext_image_copy_capture_manager_v1',
        'zwlr_layer_shell_v1', 'zwlr_screencopy_manager_v1', 'wl_compositor', 'wl_shm', 'wl_seat',
        'wl_output', 'wl_data_device_manager',
      ]
      for (const name of wanted) assert.ok(globals.has(name), `global ${name}`)
      assert.equal(globals.get('zwp_primary_selection_device_manager_v1').version, 1)
      assert.equal(globals.get('gtk_primary_selection_device_manager').version, 1)
      assert.equal(globals.get('wp_cursor_shape_manager_v1').version, 2)
      assert.equal(globals.get('zwlr_layer_shell_v1').version, 5)
      assert.equal(globals.get('zwlr_screencopy_manager_v1').version, 3)

      const bind = (name, version, id) => request(2, 0, u32(globals.get(name).name), text(name), u32(version), u32(id))
      await send(concat([
        bind('wl_compositor', 6, 3),
        bind('wl_seat', 5, 4),
        bind('wl_shm', 1, 5),
        bind('wl_output', 4, 6),
        bind('wl_data_device_manager', 3, 7),
        bind('zwp_primary_selection_device_manager_v1', 1, 8),
        bind('ext_output_image_capture_source_manager_v1', 1, 9),
        bind('ext_image_copy_capture_manager_v1', 1, 10),
        bind('wp_cursor_shape_manager_v1', 2, 11),
        bind('zwlr_layer_shell_v1', 5, 12),
        bind('zwlr_screencopy_manager_v1', 3, 13),
      ]))
      await send(concat([
        request(3, 0, u32(CLIENT.surface)),
        request(7, 1, u32(CLIENT.device), u32(4)),
        request(7, 0, u32(CLIENT.dragSource)),
        request(4, 0, u32(CLIENT.pointer)),
        request(11, 1, u32(CLIENT.cursorDevice), u32(CLIENT.pointer)),
        request(8, 0, u32(CLIENT.primarySource)),
        request(8, 1, u32(CLIENT.primaryDevice), u32(4)),
        request(CLIENT.primarySource, 0, text('text/plain;charset=utf-8')),
        request(CLIENT.primarySource, 0, text('text/plain')),
        request(CLIENT.primaryDevice, 0, u32(CLIENT.primarySource), u32(7)),
        request(CLIENT.dragSource, 0, text('text/plain;charset=utf-8')),
        request(CLIENT.dragSource, 2, u32(3)),
        request(CLIENT.device, 0, u32(CLIENT.dragSource), u32(CLIENT.surface), u32(0), u32(99)),
      ]))

      const selection = await check_event((event) =>
        event.type === EVENT_TYPES.PRIMARY_SELECTION && event.a > 0, 'PRIMARY_SELECTION')
      assert.equal(selection.b, 1)
      await check_event((event) => event.type === EVENT_TYPES.PRIMARY_OFFER_DONE && event.a === selection.a,
        'PRIMARY_OFFER_DONE')
      const offer_mime = events.find((event) =>
        event.type === EVENT_TYPES.PRIMARY_OFFER && event.a === selection.a)
      assert.ok(offer_mime !== undefined)
      assert.equal(offer_mime.text, 'text/plain;charset=utf-8\ntext/plain')
      const client_offer_frame = await check_wire((frame) =>
        frame.object === CLIENT.primaryDevice && frame.opcode === 0, 'primary data_offer')
      const client_offer_id = payload_u32(client_offer_frame.payload, 0)
      await check_wire((frame) => frame.object === client_offer_id && frame.opcode === 0, 'primary offer mime')
      await check_wire((frame) => frame.object === CLIENT.primaryDevice && frame.opcode === 1, 'primary selection event')

      const read_fd = Number(await symbols.primary_read.call(selection.a, 'text/plain'))
      assert.ok(read_fd >= 0, 'primary_read returns a pipe read fd')
      await libc.close.call(read_fd)
      const send_frame = await check_wire((frame) =>
        frame.object === CLIENT.primarySource && frame.opcode === 0, 'primary source send')
      assert.equal(read_string(send_frame.payload, 0).value, 'text/plain')

      const host_source = Number(await symbols.primary_source.call(1, 'text/plain;charset=utf-8\ntext/plain'))
      assert.ok(host_source > 0, 'primary_source id')
      await check_wire((frame) => frame.object === CLIENT.primaryDevice && frame.opcode === 0 &&
        payload_u32(frame.payload, 0) !== client_offer_id, 'host primary data_offer')
      const host_offer_frame = reader.frames.filter((frame) =>
        frame.object === CLIENT.primaryDevice && frame.opcode === 0 &&
        payload_u32(frame.payload, 0) !== client_offer_id).at(-1)
      const host_offer_id = payload_u32(host_offer_frame.payload, 0)
      await check_wire((frame) => frame.object === host_offer_id && frame.opcode === 0, 'host offer mime')
      pipe_fd = Number(await libc.open.call(`${runtime}/primary.bin`, O_RDWR | O_CREAT, 384))
      assert.ok(pipe_fd >= 0)
      assert.equal(Number(await libc.ftruncate.call(pipe_fd, 64n)), 0)
      const receive_request = request(host_offer_id, 0, text('text/plain'))
      assert.equal(await send_with_fd(libc, shim, client_fd, receive_request, pipe_fd), receive_request.length)
      const primary_send = await check_event((event) =>
        event.type === EVENT_TYPES.PRIMARY_SEND && event.a === host_source, 'PRIMARY_SEND')
      assert.equal(primary_send.text, 'text/plain')
      assert.equal(Number(await symbols.primary_supply_begin.call(primary_send.b)), 0)
      const chunk_ptr = await shim.alloc(5)
      await shim.write_bytes(chunk_ptr, encoder.encode('hello'))
      assert.equal(Number(await symbols.primary_supply_chunk.call(primary_send.b, chunk_ptr, 5)), 0)
      assert.equal(Number(await symbols.primary_supply_end.call(primary_send.b)), 0)
      await shim.free(chunk_ptr)
      assert.equal(Number(await symbols.primary_pump.call()), 0)
      await libc.lseek.call(pipe_fd, 0n, 0)
      const read_ptr = await libc.malloc.call(16n)
      assert.ok(Number(await libc.read.call(pipe_fd, read_ptr, 16n)) >= 5)
      assert.equal(decoder.decode((await readMemory(read_ptr, 5)).subarray(0, 5)), 'hello')
      await libc.free.call(read_ptr)
      assert.equal(Number(await symbols.primary_source_destroy.call(host_source)), 0)
      await check_event((event) => event.type === EVENT_TYPES.PRIMARY_CANCELLED && event.a === host_source,
        'PRIMARY_CANCELLED')
      await check_wire((frame) => frame.object === CLIENT.primaryDevice && frame.opcode === 1 &&
        payload_u32(frame.payload, 0) === 0, 'primary selection clear')

      const drag = await check_event((event) => event.type === EVENT_TYPES.DRAG_START, 'DRAG_START')
      assert.equal(drag.a, 1)
      assert.equal(drag.b, 1)
      assert.equal(drag.c, -1)
      assert.equal(drag.d, 99)
      assert.equal(drag.width, 3)
      assert.equal(drag.height, 1)
      assert.equal(drag.text, 'text/plain;charset=utf-8')
      const surface_hid = drag.b
      assert.equal(Number(await symbols.pointer_enter.call(1, surface_hid, 2, 3)), 0)
      const drag_enter = await check_event((event) =>
        event.type === EVENT_TYPES.DRAG_ENTER && event.a === drag.a, 'DRAG_ENTER')
      assert.equal(drag_enter.b, surface_hid)
      assert.equal(drag_enter.c, 2)
      assert.equal(drag_enter.d, 3)
      assert.equal(Number(await symbols.pointer_motion.call(1, 1, 4, 5)), 0)
      const drag_motion = await check_event((event) =>
        event.type === EVENT_TYPES.DRAG_MOTION && event.a === drag.a, 'DRAG_MOTION')
      assert.equal(drag_motion.b, surface_hid)
      assert.equal(drag_motion.c, 4)
      assert.equal(drag_motion.d, 5)
      assert.equal(Number(await symbols.pointer_button.call(1, 2, 272, 0)), 0)
      const drag_drop = await check_event((event) =>
        event.type === EVENT_TYPES.DRAG_DROP && event.a === drag.a, 'DRAG_DROP')
      assert.equal(drag_drop.b, surface_hid)
      assert.equal(drag_drop.c, 4)
      assert.equal(drag_drop.d, 5)
      assert.equal(Number(await symbols.pointer_leave.call(1, surface_hid)), 0)
      const drag_leave = await check_event((event) =>
        event.type === EVENT_TYPES.DRAG_LEAVE && event.a === drag.a, 'DRAG_LEAVE')
      assert.equal(drag_leave.b, surface_hid)
      assert.equal(Number(await symbols.dnd_source_action.call(drag.a, 2)), 0)
      await check_wire((frame) => frame.object === CLIENT.dragSource && frame.opcode === 5 &&
        payload_u32(frame.payload, 0) === 2, 'source action')
      assert.equal(Number(await symbols.dnd_drop_performed.call(drag.a)), 0)
      await check_wire((frame) => frame.object === CLIENT.dragSource && frame.opcode === 3, 'dnd_drop_performed')
      assert.equal(Number(await symbols.dnd_finished.call(drag.a, 2)), 0)
      await check_wire((frame) => frame.object === CLIENT.dragSource && frame.opcode === 4, 'dnd_finished')

      assert.equal(Number(await symbols.dnd_target_begin.call(77, surface_hid, 'text/plain')), 0)
      const target_offer_frame = await check_wire((frame) =>
        frame.object === CLIENT.device && frame.opcode === 0, 'drag target data_offer')
      const target_offer_id = payload_u32(target_offer_frame.payload, 0)
      assert.equal(Number(await symbols.dnd_target_enter.call(77, surface_hid, 3, 4)), 0)
      const enter = await check_wire((frame) => frame.object === CLIENT.device && frame.opcode === 1,
        'drag target enter')
      assert.equal(payload_u32(enter.payload, 0) > 0, true)
      assert.equal(payload_u32(enter.payload, 4), CLIENT.surface)
      assert.equal(payload_i32(enter.payload, 8), 3 * 256)
      assert.equal(payload_i32(enter.payload, 12), 4 * 256)
      assert.equal(payload_u32(enter.payload, 16), target_offer_id)
      await send(request(target_offer_id, 0, u32(7), text('text/plain')))
      const accept = await check_event((event) => event.type === EVENT_TYPES.DRAG_ACCEPT && event.a === 77,
        'DRAG_ACCEPT')
      assert.equal(accept.b, 7)
      assert.equal(accept.text, 'text/plain')
      await send(request(target_offer_id, 4, u32(3), u32(1)))
      const actions = await check_event((event) =>
        event.type === EVENT_TYPES.DRAG_TARGET_ACTIONS && event.a === 77, 'DRAG_TARGET_ACTIONS')
      assert.equal(actions.b, 3)
      assert.equal(actions.c, 1)
      await send(request(target_offer_id, 3))
      const finish = await check_event((event) =>
        event.type === EVENT_TYPES.DRAG_TARGET_FINISH && event.a === 77, 'DRAG_TARGET_FINISH')
      assert.equal(finish.b, 1)
      assert.equal(Number(await symbols.dnd_target_leave.call(77)), 0)
      await check_wire((frame) => frame.object === CLIENT.device && frame.opcode === 2, 'drag target leave')

      await send(request(CLIENT.cursorDevice, 1, u32(55), u32(9)))
      const shape = await check_event((event) => event.type === EVENT_TYPES.CURSOR_SHAPE, 'CURSOR_SHAPE')
      assert.equal(shape.a, 1)
      assert.equal(shape.b, 55)
      assert.equal(shape.c, 9)
      assert.ok(shape.d > 0)

      await send(request(9, 0, u32(CLIENT.captureSource), u32(6)))
      await send(request(10, 0, u32(CLIENT.session), u32(CLIENT.captureSource), u32(0)))
      const session_event = await check_event((event) =>
        event.type === EVENT_TYPES.CAPTURE_SESSION, 'CAPTURE_SESSION')
      assert.equal(session_event.b, 0)
      assert.equal(session_event.c, 0)
      assert.equal(session_event.d, 0)
      assert.equal(Number(await symbols.capture_session_configure.call(session_event.a, 64, 48, 0)), 0)
      const buffer_size = await check_wire((frame) => frame.object === CLIENT.session && frame.opcode === 0,
        'capture session buffer_size')
      assert.equal(payload_u32(buffer_size.payload, 0), 64)
      assert.equal(payload_u32(buffer_size.payload, 4), 48)
      await check_wire((frame) => frame.object === CLIENT.session && frame.opcode === 4, 'capture session done')
      assert.equal(Number(await symbols.capture_session_configure.call(session_event.a, 64, 48, 1)), 0)
      const rotated_size = await check_wire((frame) => frame.object === CLIENT.session &&
        frame.opcode === 0 && payload_u32(frame.payload, 0) === 48 && payload_u32(frame.payload, 4) === 64,
      'capture session rotated buffer_size')
      assert.equal(payload_u32(rotated_size.payload, 0), 48)
      assert.equal(payload_u32(rotated_size.payload, 4), 64)

      buffer_fd = Number(await libc.open.call(`${runtime}/frame.bin`, O_RDWR | O_CREAT, 384))
      assert.ok(buffer_fd >= 0)
      assert.equal(Number(await libc.ftruncate.call(buffer_fd, 64n * 48n * 4n)), 0)
      const pool_request = request(5, 0, u32(CLIENT.pool), u32(64 * 48 * 4))
      assert.equal(await send_with_fd(libc, shim, client_fd, pool_request, buffer_fd), pool_request.length)
      await send(concat([
        request(CLIENT.pool, 0, u32(CLIENT.buffer), u32(0), u32(64), u32(48), u32(256), u32(0)),
        request(CLIENT.session, 0, u32(CLIENT.frame)),
        request(CLIENT.frame, 1, u32(CLIENT.buffer)),
        request(CLIENT.frame, 2, u32(0), u32(0), u32(64), u32(48)),
        request(CLIENT.frame, 3),
      ]))
      const capture_frame = await check_event((event) =>
        event.type === EVENT_TYPES.CAPTURE_FRAME, 'CAPTURE_FRAME')
      assert.equal(capture_frame.b, session_event.a)
      assert.equal(capture_frame.width, 64)
      assert.equal(capture_frame.height, 48)
      const pixel_ptr = await shim.alloc(64 * 48 * 4)
      const pixels = new Uint8Array(64 * 48 * 4)
      pixels[0] = 0x11
      pixels[1] = 0x22
      pixels[2] = 0x33
      pixels[3] = 0x44
      await shim.write_bytes(pixel_ptr, pixels)
      assert.equal(Number(await symbols.capture_write.call(capture_frame.a, capture_frame.c, pixel_ptr, 64, 48, 256)), 0)
      assert.equal(Number(await symbols.capture_damage.call(capture_frame.a, 0, 0, 64, 48)), 0)
      assert.equal(Number(await symbols.capture_ready.call(capture_frame.a, 1)), 0)
      await check_wire((frame) => frame.object === CLIENT.frame && frame.opcode === 1, 'capture frame damage')
      const transform = await check_wire((frame) => frame.object === CLIENT.frame && frame.opcode === 0,
        'capture transform')
      assert.equal(payload_u32(transform.payload, 0), 1)
      await check_wire((frame) => frame.object === CLIENT.frame && frame.opcode === 2, 'capture presentation_time')
      await check_wire((frame) => frame.object === CLIENT.frame && frame.opcode === 3, 'capture ready')
      await libc.lseek.call(buffer_fd, 0n, 0)
      const pixel_read = await libc.malloc.call(4n)
      assert.equal(Number(await libc.read.call(buffer_fd, pixel_read, 4n)), 4)
      assert.deepEqual([...await readMemory(pixel_read, 4)], [0x11, 0x22, 0x33, 0x44])
      await libc.free.call(pixel_read)
      await shim.free(pixel_ptr)
      await send(concat([
        request(CLIENT.session, 0, u32(CLIENT.frame2)),
        request(CLIENT.frame2, 1, u32(CLIENT.buffer)),
        request(CLIENT.frame2, 3),
      ]))
      const capture_frame2 = await check_event((event) =>
        event.type === EVENT_TYPES.CAPTURE_FRAME && event.a !== capture_frame.a, 'CAPTURE_FRAME 2')
      assert.equal(Number(await symbols.capture_failed.call(capture_frame2.a, 2)), 0)
      const failed = await check_wire((frame) => frame.object === CLIENT.frame2 && frame.opcode === 4,
        'capture failed')
      assert.equal(payload_u32(failed.payload, 0), 2)
      await send(request(CLIENT.session, 1))
      await check_event((event) => event.type === EVENT_TYPES.CAPTURE_CANCEL && event.a === session_event.a,
        'CAPTURE_CANCEL')

      await send(concat([
        request(12, 0, u32(CLIENT.layer), u32(CLIENT.surface), u32(6), u32(2), text('dominux-test')),
        request(CLIENT.layer, 0, u32(0), u32(40)),
        request(CLIENT.layer, 1, u32(13)),
        request(CLIENT.layer, 2, u32(40)),
        request(CLIENT.layer, 3, u32(2), u32(0), u32(0), u32(0)),
        request(CLIENT.layer, 4, u32(2)),
        request(CLIENT.layer, 8, u32(3)),
        request(CLIENT.surface, 6),
      ]))
      const layer_create = await check_event((event) => event.type === EVENT_TYPES.LAYER_CREATE, 'LAYER_CREATE')
      assert.equal(layer_create.a, surface_hid)
      assert.equal(layer_create.c, 2)
      assert.equal(layer_create.d, 0)
      const size_event = await check_event((event) => event.type === EVENT_TYPES.LAYER_SIZE, 'LAYER_SIZE')
      assert.equal(size_event.b, 0)
      assert.equal(size_event.c, 40)
      const margin_event = await check_event((event) => event.type === EVENT_TYPES.LAYER_MARGIN, 'LAYER_MARGIN')
      assert.equal(margin_event.b, 2)
      assert.equal(margin_event.width, 0)
      const keyboard_event = await check_event((event) => event.type === EVENT_TYPES.LAYER_KEYBOARD, 'LAYER_KEYBOARD')
      assert.equal(keyboard_event.b, 2)
      const layer_event = await check_event((event) => event.type === EVENT_TYPES.LAYER_LAYER, 'LAYER_LAYER')
      assert.equal(layer_event.b, 3)
      await check_event((event) => event.type === EVENT_TYPES.LAYER_MAP && event.a === surface_hid, 'LAYER_MAP')
      assert.equal(Number(await symbols.layer_configure.call(surface_hid, 1920, 40)), 0)
      const configure = await check_wire((frame) => frame.object === CLIENT.layer && frame.opcode === 0,
        'layer configure')
      assert.ok(payload_u32(configure.payload, 0) > 0)
      assert.equal(payload_u32(configure.payload, 4), 1920)
      assert.equal(payload_u32(configure.payload, 8), 40)
      assert.equal(Number(await symbols.layer_configure.call(surface_hid, 0, 0)), 0)
      const zero_configure = await check_wire((frame) => frame.object === CLIENT.layer &&
        frame.opcode === 0 && payload_u32(frame.payload, 4) === 0 && payload_u32(frame.payload, 8) === 0,
      'layer configure zero size')
      assert.equal(payload_u32(zero_configure.payload, 4), 0)
      assert.equal(payload_u32(zero_configure.payload, 8), 0)
      await send(concat([request(CLIENT.surface, 1, u32(0), u32(0), u32(0)), request(CLIENT.surface, 6)]))
      await check_event((event) => event.type === EVENT_TYPES.LAYER_UNMAP && event.a === surface_hid, 'LAYER_UNMAP')

      await send(request(13, 0, u32(CLIENT.screencopyFrame), u32(0), u32(6)))
      const screencopy_event = await check_event((event) =>
        event.type === EVENT_TYPES.SCREENCOPY_FRAME, 'SCREENCOPY_FRAME')
      assert.equal(screencopy_event.b, 0)
      assert.equal(screencopy_event.c, 0)
      assert.equal(Number(await symbols.screencopy_buffer.call(screencopy_event.a, 0, 64, 48, 256)), 0)
      const sc_buffer = await check_wire((frame) => frame.object === CLIENT.screencopyFrame && frame.opcode === 0,
        'screencopy buffer')
      assert.equal(payload_u32(sc_buffer.payload, 0), 0)
      assert.equal(payload_u32(sc_buffer.payload, 4), 64)
      assert.equal(payload_u32(sc_buffer.payload, 8), 48)
      assert.equal(payload_u32(sc_buffer.payload, 12), 256)
      await check_wire((frame) => frame.object === CLIENT.screencopyFrame && frame.opcode === 6,
        'screencopy buffer_done')
      await send(request(CLIENT.screencopyFrame, 2, u32(CLIENT.buffer)))
      const copy_event = await check_event((event) =>
        event.type === EVENT_TYPES.SCREENCOPY_COPY && event.a === screencopy_event.a, 'SCREENCOPY_COPY')
      assert.equal(copy_event.c, 1)
      const sc_ptr = await shim.alloc(64 * 48 * 4)
      await shim.write_bytes(sc_ptr, new Uint8Array(64 * 48 * 4).fill(9))
      assert.equal(Number(await symbols.screencopy_write.call(screencopy_event.a, copy_event.b, sc_ptr, 64, 48, 256)), 0)
      assert.equal(Number(await symbols.screencopy_damage.call(screencopy_event.a, 0, 0, 64, 48)), 0)
      assert.equal(Number(await symbols.screencopy_ready.call(screencopy_event.a)), 0)
      await shim.free(sc_ptr)
      await check_wire((frame) => frame.object === CLIENT.screencopyFrame && frame.opcode === 4, 'screencopy damage')
      await check_wire((frame) => frame.object === CLIENT.screencopyFrame && frame.opcode === 1, 'screencopy flags')
      await check_wire((frame) => frame.object === CLIENT.screencopyFrame && frame.opcode === 2, 'screencopy ready')
      await send(request(13, 0, u32(CLIENT.screencopyFrame2), u32(0), u32(6)))
      const screencopy2 = await check_event((event) =>
        event.type === EVENT_TYPES.SCREENCOPY_FRAME && event.a !== screencopy_event.a, 'SCREENCOPY_FRAME 2')
      assert.equal(Number(await symbols.screencopy_failed.call(screencopy2.a)), 0)
      await check_wire((frame) => frame.object === CLIENT.screencopyFrame2 && frame.opcode === 3, 'screencopy failed')
    } finally {
      if (pipe_fd >= 0) await libc.close.call(pipe_fd).catch(noop)
      if (buffer_fd >= 0) await libc.close.call(buffer_fd).catch(noop)
      if (reader !== null) await reader.close().catch(noop)
      if (client_fd >= 0) await libc.close.call(client_fd).catch(noop)
      await libc.free.call(user).catch(noop)
      await symbols.stop.call()
      await libc.unsetenv.call('XDG_RUNTIME_DIR')
      await libcApi.close().catch(noop)
      await remove(runtime, { recursive: true }).catch(noop)
      await lib.close().catch(noop)
    }
  })
}
