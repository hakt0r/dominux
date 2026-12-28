// wayland-native-m3 — raw wire client checks the M3 globals, text-input-v3
// handshake and input-method-v2/popup/idle/activation events.

import { test, assert } from 'test:runner'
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
    if (input === null) input = await libc.malloc.call(4096n)
    const got = Number(await libc.read.call(fd, input, 4096n))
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
  test.skip('wayland native M3 integration (libdominux-wl.so.1 or libwayland-server unavailable)', () => {})
} else {
  await test('native host serves text-input-v3, input-method-v2, activation, icons and idle', async () => {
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
      keyboard_enter: await lib.symbol('dxwl_keyboard_enter', 'i32(i32,i32)'),
      preedit: await lib.symbol('dxwl_text_input_preedit', 'i32(i32,str,i32,i32)'),
      commit_string: await lib.symbol('dxwl_text_input_commit_string', 'i32(i32,str)'),
      delete: await lib.symbol('dxwl_text_input_delete_surrounding', 'i32(i32,i32,i32)'),
      ti_done: await lib.symbol('dxwl_text_input_done', 'i32(i32)'),
      im_activate: await lib.symbol('dxwl_input_method_activate', 'i32(i32)'),
      im_content: await lib.symbol('dxwl_input_method_content_type', 'i32(i32,i32,i32)'),
      im_surround: await lib.symbol('dxwl_input_method_surrounding_text', 'i32(i32,str,i32,i32)'),
      im_cause: await lib.symbol('dxwl_input_method_text_change_cause', 'i32(i32,i32)'),
      im_done: await lib.symbol('dxwl_input_method_done', 'i32(i32)'),
      popup_rect: await lib.symbol('dxwl_input_popup_rect', 'i32(i32,i32,i32,i32,i32)'),
      idle_idled: await lib.symbol('dxwl_idle_notification_idled', 'i32(i32)'),
      idle_resumed: await lib.symbol('dxwl_idle_notification_resumed', 'i32(i32)'),
    }
    const runtime = `/tmp/dominux-wayland-m3-${Date.now()}-${Math.floor(Math.random() * 100000)}`
    const socket_name = 'dominux-native-m3'
    const socket_path = `${runtime}/${socket_name}`
    await mkdir(runtime)
    assert.equal(Number(await libc.setenv.call('XDG_RUNTIME_DIR', runtime, 1)), 0)
    assert.equal(Number(await symbols.start.call(socket_name)), 0)
    let client_fd = -1
    let reader = null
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
        'zwp_text_input_manager_v3', 'zwp_input_method_manager_v2', 'zwp_input_panel_v1',
        'zwp_virtual_keyboard_manager_v1', 'xdg_activation_v1', 'xdg_toplevel_icon_manager_v1',
        'zwp_idle_inhibit_manager_v1', 'ext_idle_notifier_v1', 'wl_compositor', 'wl_seat',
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
      assert.equal(globals.get('zwp_text_input_manager_v3').version, 2)
      assert.equal(globals.get('zwp_input_method_manager_v2').version, 1)
      assert.equal(globals.get('ext_idle_notifier_v1').version, 2)
      assert.equal(globals.get('xdg_toplevel_icon_manager_v1').version, 1)
      const bind = (name, iface, version, id) => request(2, 0, u32(name), text(iface), u32(version), u32(id))
      const compositor = globals.get('wl_compositor').name
      const seat = globals.get('wl_seat').name
      await write_bytes(libc, client_fd, concat([
        bind(compositor, 'wl_compositor', 6, 3),
        bind(seat, 'wl_seat', 5, 4),
        bind(globals.get('zwp_text_input_manager_v3').name, 'zwp_text_input_manager_v3', 2, 5),
        bind(globals.get('zwp_input_method_manager_v2').name, 'zwp_input_method_manager_v2', 1, 6),
        bind(globals.get('xdg_activation_v1').name, 'xdg_activation_v1', 1, 7),
        bind(globals.get('xdg_toplevel_icon_manager_v1').name, 'xdg_toplevel_icon_manager_v1', 1, 8),
        bind(globals.get('ext_idle_notifier_v1').name, 'ext_idle_notifier_v1', 2, 9),
        request(3, 0, u32(10)),
        request(5, 1, u32(11), u32(4)),
      ]))
      await reader.until((frames) => frames.some((frame) => frame.object === 8 && frame.opcode === 1))
      assert.ok(reader.frames.some((frame) => frame.object === 8 && frame.opcode === 0), 'icon manager advertised a preferred size')

      assert.equal(Number(await symbols.keyboard_enter.call(1, 1)), 0)
      await reader.until((frames) => frames.some((frame) => frame.object === 11 && frame.opcode === 0))
      const enter = reader.frames.find((frame) => frame.object === 11 && frame.opcode === 0)
      assert.equal(new DataView(enter.payload.buffer, enter.payload.byteOffset, 4).getUint32(0, true), 10)

      await write_bytes(libc, client_fd, concat([
        request(11, 1),
        request(11, 3, text('hello'), i32(5), i32(5)),
        request(11, 5, u32(0x200), u32(0)),
        request(11, 6, i32(10), i32(20), i32(30), i32(40)),
        request(11, 7),
      ]))
      await reader.until((frames) => frames.some((frame) => frame.object === 11 && frame.opcode === 5))
      const done = reader.frames.find((frame) => frame.object === 11 && frame.opcode === 5)
      assert.equal(new DataView(done.payload.buffer, done.payload.byteOffset, 4).getUint32(0, true), 1)

      assert.equal(Number(await symbols.preedit.call(1, 'ni', 2, 2)), 0)
      assert.equal(Number(await symbols.delete.call(1, 1, 0)), 0)
      assert.equal(Number(await symbols.commit_string.call(1, '你')), 0)
      assert.equal(Number(await symbols.ti_done.call(1)), 0)
      await reader.until((frames) => frames.filter((frame) => frame.object === 11 && frame.opcode === 5).length === 2)
      const text_frames = reader.frames.filter((frame) => frame.object === 11)
      const preedit = text_frames.find((frame) => frame.opcode === 2)
      const preedit_view = read_string(preedit.payload, 0)
      assert.equal(preedit_view.value, 'ni')
      assert.equal(new DataView(preedit.payload.buffer, preedit.payload.byteOffset).getInt32(preedit_view.next, true), 2)
      assert.equal(new DataView(preedit.payload.buffer, preedit.payload.byteOffset).getInt32(preedit_view.next + 4, true), 2)
      const committed = text_frames.find((frame) => frame.opcode === 3)
      assert.equal(read_string(committed.payload, 0).value, '你')
      const deleted = text_frames.find((frame) => frame.opcode === 4)
      assert.deepEqual([
        new DataView(deleted.payload.buffer, deleted.payload.byteOffset).getUint32(0, true),
        new DataView(deleted.payload.buffer, deleted.payload.byteOffset).getUint32(4, true),
      ], [1, 0])

      await write_bytes(libc, client_fd, request(6, 0, u32(4), u32(12)))
      await reader.until(() => false, 30)
      assert.equal(Number(await symbols.im_activate.call(1)), 0)
      assert.equal(Number(await symbols.im_content.call(1, 0x200, 0)), 0)
      assert.equal(Number(await symbols.im_surround.call(1, 'hello', 5, 5)), 0)
      assert.equal(Number(await symbols.im_cause.call(1, 1)), 0)
      assert.equal(Number(await symbols.im_done.call(1)), 0)
      await reader.until((frames) => frames.some((frame) => frame.object === 12 && frame.opcode === 5))
      const im_frames = reader.frames.filter((frame) => frame.object === 12)
      assert.ok(im_frames.some((frame) => frame.opcode === 0), 'activate')
      assert.ok(!im_frames.some((frame) => frame.opcode === 1), 'no deactivation on activation')
      const content = im_frames.find((frame) => frame.opcode === 4)
      assert.deepEqual([
        new DataView(content.payload.buffer, content.payload.byteOffset).getUint32(0, true),
        new DataView(content.payload.buffer, content.payload.byteOffset).getUint32(4, true),
      ], [0x200, 0])
      const surround = im_frames.find((frame) => frame.opcode === 2)
      const surround_view = read_string(surround.payload, 0)
      assert.equal(surround_view.value, 'hello')
      assert.equal(new DataView(surround.payload.buffer, surround.payload.byteOffset).getUint32(surround_view.next, true), 5)
      assert.equal(new DataView(surround.payload.buffer, surround.payload.byteOffset).getUint32(surround_view.next + 4, true), 5)
      assert.equal(Number(await symbols.popup_rect.call(1, 10, 20, 30, 40)), -1, 'no popup exists yet')

      await write_bytes(libc, client_fd, request(7, 1, u32(13)))
      await write_bytes(libc, client_fd, concat([
        request(13, 0, u32(77), u32(4)),
        request(13, 1, text('org.test')),
        request(13, 3),
      ]))
      await reader.until((frames) => frames.some((frame) => frame.object === 13 && frame.opcode === 0))
      const token_event = reader.frames.find((frame) => frame.object === 13 && frame.opcode === 0)
      assert.equal(read_string(token_event.payload, 0).value, 'dominux-activate-1')
      await write_bytes(libc, client_fd, request(7, 2, text('dominux-activate-1'), u32(10)))

      await write_bytes(libc, client_fd, request(9, 1, u32(14), u32(5000), u32(4)))
      await reader.until(() => false, 30)
      assert.equal(Number(await symbols.idle_idled.call(1)), 0)
      await reader.until((frames) => frames.some((frame) => frame.object === 14 && frame.opcode === 0))
      assert.equal(Number(await symbols.idle_resumed.call(1)), 0)
      await reader.until((frames) => frames.some((frame) => frame.object === 14 && frame.opcode === 1))
      assert.ok(reader.frames.some((frame) => frame.object === 14 && frame.opcode === 1))

      await write_bytes(libc, client_fd, concat([
        request(3, 0, u32(15)),
        request(12, 4, u32(16), u32(15)),
      ]))
      await reader.until(() => false, 30)
      await write_bytes(libc, client_fd, concat([
        request(11, 6, i32(1), i32(2), i32(3), i32(4)),
        request(11, 7),
        request(10, 6),
      ]))
      await reader.until((frames) => frames.some((frame) => frame.object === 16 && frame.opcode === 0))
      const rectangle = reader.frames.find((frame) => frame.object === 16 && frame.opcode === 0)
      const rect_view = new DataView(rectangle.payload.buffer, rectangle.payload.byteOffset, 16)
      assert.deepEqual([
        rect_view.getInt32(0, true), rect_view.getInt32(4, true),
        rect_view.getInt32(8, true), rect_view.getInt32(12, true),
      ], [1, 2, 3, 4])
      assert.equal(Number(await symbols.popup_rect.call(1, 5, 6, 7, 8)), 0)
      await reader.until((frames) => frames.filter((frame) => frame.object === 16 && frame.opcode === 0).length === 2)
      const forced = reader.frames.filter((frame) => frame.object === 16 && frame.opcode === 0).at(-1)
      const forced_view = new DataView(forced.payload.buffer, forced.payload.byteOffset, 16)
      assert.deepEqual([
        forced_view.getInt32(0, true), forced_view.getInt32(4, true),
        forced_view.getInt32(8, true), forced_view.getInt32(12, true),
      ], [5, 6, 7, 8])

      assert.equal(globals.get('zwp_input_panel_v1').version, 1)
      assert.equal(globals.get('zwp_virtual_keyboard_manager_v1').version, 1)
      await write_bytes(libc, client_fd, concat([
        bind(globals.get('zwp_input_panel_v1').name, 'zwp_input_panel_v1', 1, 17),
        bind(globals.get('zwp_virtual_keyboard_manager_v1').name, 'zwp_virtual_keyboard_manager_v1', 1, 18),
        request(17, 0, u32(19), u32(15)),
        request(18, 0, u32(4), u32(20)),
        request(19, 1),
        request(20, 1, u32(100), u32(30), u32(1)),
        request(20, 2, u32(0), u32(0), u32(0), u32(0)),
        request(1, 0, u32(21)),
      ]))
      await reader.until((frames) => frames.some((frame) => frame.object === 21 && frame.opcode === 0))
      assert.ok(reader.frames.some((frame) => frame.object === 21 && frame.opcode === 0), 'input panel and virtual keyboard requests kept the client alive')

      await write_bytes(libc, client_fd, concat([
        bind(globals.get('zwp_idle_inhibit_manager_v1').name, 'zwp_idle_inhibit_manager_v1', 1, 22),
        request(22, 1, u32(23), u32(15)),
        request(23, 0),
        request(1, 0, u32(24)),
      ]))
      await reader.until((frames) => frames.some((frame) => frame.object === 24 && frame.opcode === 0))
      assert.ok(reader.frames.some((frame) => frame.object === 24 && frame.opcode === 0), 'idle inhibitor destroyed cleanly')
    } finally {
      if (reader !== null) await reader.close().catch(noop)
      if (client_fd >= 0) await libc.close.call(client_fd)
      await symbols.stop.call()
      await libc.unsetenv.call('XDG_RUNTIME_DIR')
      await libcApi.close().catch(noop)
      await remove(runtime, { recursive: true }).catch(noop)
      await lib.close().catch(noop)
    }
  })
}
