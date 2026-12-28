import { assert } from 'test:runner'
import { dlopen, readMemory, writeMemory } from 'rt:ffi'
import { EVENT_BYTES, EVENT_TYPES, parse_event } from '../src/wayland/events.js'
import {
  AF_UNIX,
  concat,
  create_reader,
  encoder,
  payload_u32,
  poll_readable,
  request,
  SOCK_STREAM,
  SOCKADDR_UN_PATH,
  SOCKADDR_UN_SIZE,
  text,
  the_null,
  u32,
  write_bytes,
} from './wayland-native-m5-helpers.js'

export const load_handles = async (lib) => {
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
  return { libc, libcApi, symbols }
}

export const create_event_hub = async (lib, libc, symbols) => {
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
  return { events, drain_events, user }
}

export const CLIENT = Object.freeze({
  surface: 14,
  device: 15,
  dragSource: 16,
  pointer: 17,
  cursorDevice: 18,
  primarySource: 19,
  primaryDevice: 20,
  captureSource: 21,
  session: 22,
  pool: 23,
  buffer: 24,
  frame: 25,
  frame2: 26,
  layer: 27,
  screencopyFrame: 28,
  screencopyFrame2: 29,
})

export const connect_client = async (libc, socket_path) => {
  const client_fd = Number(await libc.socket.call(AF_UNIX, SOCK_STREAM, 0))
  assert.ok(client_fd >= 0)
  const address = await libc.malloc.call(BigInt(SOCKADDR_UN_SIZE))
  const address_bytes = new Uint8Array(SOCKADDR_UN_SIZE)
  new DataView(address_bytes.buffer).setUint16(0, AF_UNIX, true)
  address_bytes.set(encoder.encode(socket_path), SOCKADDR_UN_PATH)
  await writeMemory(address, address_bytes)
  assert.equal(Number(await libc.connect.call(client_fd, address, 2 + socket_path.length + 1)), 0)
  await libc.free.call(address)
  await libc.sleep_us.call(20000)
  const reader = create_reader(libc, client_fd)
  return { client_fd, reader }
}

export const create_wire_client = ({ libc, symbols, client_fd, reader, events, drain_events }) => {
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
  return { check_event, check_wire, send, pump_wire }
}

export const run_layer_and_screencopy = async ({ symbols, shim, surface_hid, send, check_event, check_wire }) => {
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
  const configure = await check_wire(
    (frame) => frame.object === CLIENT.layer && frame.opcode === 0,
    'layer configure',
  )
  assert.ok(payload_u32(configure.payload, 0) > 0)
  assert.equal(payload_u32(configure.payload, 4), 1920)
  assert.equal(payload_u32(configure.payload, 8), 40)
  assert.equal(Number(await symbols.layer_configure.call(surface_hid, 0, 0)), 0)
  const zero_configure = await check_wire(
    (frame) =>
      frame.object === CLIENT.layer &&
      frame.opcode === 0 && payload_u32(frame.payload, 4) === 0 && payload_u32(frame.payload, 8) === 0,
    'layer configure zero size',
  )
  assert.equal(payload_u32(zero_configure.payload, 4), 0)
  assert.equal(payload_u32(zero_configure.payload, 8), 0)
  await send(concat([request(CLIENT.surface, 1, u32(0), u32(0), u32(0)), request(CLIENT.surface, 6)]))
  await check_event((event) => event.type === EVENT_TYPES.LAYER_UNMAP && event.a === surface_hid, 'LAYER_UNMAP')

  await send(request(13, 0, u32(CLIENT.screencopyFrame), u32(0), u32(6)))
  const screencopy_event = await check_event(
    (event) => event.type === EVENT_TYPES.SCREENCOPY_FRAME,
    'SCREENCOPY_FRAME',
  )
  assert.equal(screencopy_event.b, 0)
  assert.equal(screencopy_event.c, 0)
  assert.equal(Number(await symbols.screencopy_buffer.call(screencopy_event.a, 0, 64, 48, 256)), 0)
  const sc_buffer = await check_wire(
    (frame) => frame.object === CLIENT.screencopyFrame && frame.opcode === 0,
    'screencopy buffer',
  )
  assert.equal(payload_u32(sc_buffer.payload, 0), 0)
  assert.equal(payload_u32(sc_buffer.payload, 4), 64)
  assert.equal(payload_u32(sc_buffer.payload, 8), 48)
  assert.equal(payload_u32(sc_buffer.payload, 12), 256)
  await check_wire(
    (frame) => frame.object === CLIENT.screencopyFrame && frame.opcode === 6,
    'screencopy buffer_done',
  )
  await send(request(CLIENT.screencopyFrame, 2, u32(CLIENT.buffer)))
  const copy_event = await check_event(
    (event) => event.type === EVENT_TYPES.SCREENCOPY_COPY && event.a === screencopy_event.a,
    'SCREENCOPY_COPY',
  )
  assert.equal(copy_event.c, 1)
  const sc_ptr = await shim.alloc(64 * 48 * 4)
  await shim.write_bytes(sc_ptr, new Uint8Array(64 * 48 * 4).fill(9))
  assert.equal(
    Number(await symbols.screencopy_write.call(screencopy_event.a, copy_event.b, sc_ptr, 64, 48, 256)),
    0,
  )
  assert.equal(Number(await symbols.screencopy_damage.call(screencopy_event.a, 0, 0, 64, 48)), 0)
  assert.equal(Number(await symbols.screencopy_ready.call(screencopy_event.a)), 0)
  await shim.free(sc_ptr)
  await check_wire((frame) => frame.object === CLIENT.screencopyFrame && frame.opcode === 4, 'screencopy damage')
  await check_wire((frame) => frame.object === CLIENT.screencopyFrame && frame.opcode === 1, 'screencopy flags')
  await check_wire((frame) => frame.object === CLIENT.screencopyFrame && frame.opcode === 2, 'screencopy ready')
  await send(request(13, 0, u32(CLIENT.screencopyFrame2), u32(0), u32(6)))
  const screencopy2 = await check_event(
    (event) => event.type === EVENT_TYPES.SCREENCOPY_FRAME && event.a !== screencopy_event.a,
    'SCREENCOPY_FRAME 2',
  )
  assert.equal(Number(await symbols.screencopy_failed.call(screencopy2.a)), 0)
  await check_wire((frame) => frame.object === CLIENT.screencopyFrame2 && frame.opcode === 3, 'screencopy failed')
}
