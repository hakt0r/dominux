// wayland-native — opt-in integration check against the real libdominux-wl.so.1
// and libwayland-server.so.0. Skips cleanly when either is unavailable.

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
  return new TextDecoder().decode(end < 0 ? bytes : bytes.subarray(0, end))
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
  const bytes_out = ready > 0 ? await readMemory(memory, 8) : null
  const revents = bytes_out === null
    ? 0
    : new DataView(bytes_out.buffer, bytes_out.byteOffset, bytes_out.byteLength).getInt16(6, true)
  await libc.free.call(memory)
  return (revents & POLLIN) !== 0
}

const probed = await probe()

if (probed === null) {
  test.skip('wayland native integration (libdominux-wl.so.1 or libwayland-server unavailable)', () => {})
} else {
  await test('the native host exposes the ABI, gates input without focus and serves wl_display.sync', async () => {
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
      abi: await lib.symbol('dxwl_abi', 'i32()'),
      start: await lib.symbol('dxwl_start', 'i32(str)'),
      stop: await lib.symbol('dxwl_stop', 'void()'),
      socket: await lib.symbol('dxwl_socket', 'ptr()'),
      dispatch: await lib.symbol('dxwl_dispatch', 'i32(i32)'),
      flush: await lib.symbol('dxwl_flush', 'i32()'),
      dropped: await lib.symbol('dxwl_events_dropped', 'i32()'),
      ack: await lib.symbol('dxwl_event_ack', 'i32(i32)'),
      pump: await lib.symbol('dxwl_data_pump', 'i32()'),
      repeat: await lib.symbol('dxwl_keyboard_repeat_info', 'i32(i32,i32,i32)'),
      frame: await lib.symbol('dxwl_pointer_frame', 'i32(i32)'),
      source: await lib.symbol('dxwl_pointer_axis_source', 'i32(i32,i32)'),
      value120: await lib.symbol('dxwl_pointer_axis_value120', 'i32(i32,i32,i32)'),
      discrete: await lib.symbol('dxwl_pointer_axis_discrete', 'i32(i32,i32,i32)'),
      key: await lib.symbol('dxwl_keyboard_key', 'i32(i32,i32,i32,i32)'),
      button: await lib.symbol('dxwl_pointer_button', 'i32(i32,i32,i32,i32)'),
      motion: await lib.symbol('dxwl_pointer_motion', 'i32(i32,i32,i32,i32)'),
      modifiers: await lib.symbol('dxwl_keyboard_modifiers', 'i32(i32,i32,i32,i32,i32)'),
    }
    assert.equal(Number(await symbols.abi.call()), 2, 'ABI version is 2')
    const runtime = `/tmp/dominux-wayland-native-${Date.now()}-${Math.floor(Math.random() * 100000)}`
    const socket_name = 'dominux-native-test'
    const socket_path = `${runtime}/${socket_name}`
    await mkdir(runtime)
    assert.equal(Number(await libc.setenv.call('XDG_RUNTIME_DIR', runtime, 1)), 0)
    const started = Number(await symbols.start.call(socket_name))
    assert.equal(started, 0, 'dxwl_start succeeds when libwayland-server is present')
    let client_fd = -1
    try {
      const path = decode_cstr(await readMemory(await symbols.socket.call(), 512))
      assert.equal(path, socket_path)
      assert.equal(Number(await symbols.frame.call(1)), -1, 'no pointer focus means no broadcast frame')
      assert.equal(Number(await symbols.source.call(1, 0)), -1)
      assert.equal(Number(await symbols.value120.call(1, 0, 120)), -1)
      assert.equal(Number(await symbols.discrete.call(1, 0, 1)), -1)
      assert.equal(Number(await symbols.key.call(1, 0, 30, 1)), -1, 'key without focus is rejected')
      assert.equal(Number(await symbols.button.call(1, 0, 272, 1)), -1)
      assert.equal(Number(await symbols.motion.call(1, 0, 10, 10)), -1)
      assert.equal(Number(await symbols.modifiers.call(1, 1, 0, 0, 0)), -1)
      assert.equal(Number(await symbols.repeat.call(1, 25, 600)), 0)
      assert.equal(Number(await symbols.pump.call()), 0)
      assert.equal(Number(await symbols.dropped.call()), 0)
      assert.equal(Number(await symbols.ack.call(0)), 0)

      client_fd = Number(await libc.socket.call(AF_UNIX, SOCK_STREAM, 0))
      assert.ok(client_fd >= 0, 'client socket created')
      const address = await libc.malloc.call(BigInt(SOCKADDR_UN_SIZE))
      const address_bytes = new Uint8Array(SOCKADDR_UN_SIZE)
      const address_view = new DataView(address_bytes.buffer)
      address_view.setUint16(0, AF_UNIX, true)
      address_bytes.set(new TextEncoder().encode(socket_path), SOCKADDR_UN_PATH)
      await writeMemory(address, address_bytes)
      assert.equal(Number(await libc.connect.call(client_fd, address, 2 + socket_path.length + 1)), 0)
      await libc.free.call(address)
      assert.equal(Number(await libc.sleep_us.call(20000)), 0)

      const message = new Uint8Array(12)
      const message_view = new DataView(message.buffer)
      message_view.setUint32(0, 1, true)
      message_view.setUint32(4, (12 << 16) | 0, true)
      message_view.setUint32(8, 2, true)
      const out = await libc.malloc.call(12n)
      await writeMemory(out, message)
      assert.equal(Number(await libc.write.call(client_fd, out, 12n)), 12)
      await libc.free.call(out)

      const input = await libc.malloc.call(64n)
      let response = null
      const deadline = Date.now() + 1500
      while (Date.now() < deadline && response === null) {
        await symbols.dispatch.call(0)
        await symbols.flush.call()
        if (await poll_readable(libc, client_fd, 20)) {
          const got = Number(await libc.read.call(client_fd, input, 64n))
          if (got >= 12) response = await readMemory(input, got)
        }
        if (response === null) await libc.sleep_us.call(2000)
      }
      await libc.free.call(input)
      assert.ok(response !== null, 'wl_display.sync produced a wire reply')
      const reply = new DataView(response.buffer, response.byteOffset, response.byteLength)
      assert.equal(reply.getUint32(0, true), 2, 'reply targets the callback new_id')
      assert.equal(reply.getUint32(4, true) & 0xffff, 0, 'wl_callback.done opcode')
      assert.equal((reply.getUint32(4, true) >>> 16) & 0xffff, 12, '12-byte done event')
      assert.equal(Number(await symbols.dropped.call()), 0)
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
