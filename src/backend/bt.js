import { dlopen, isPointer, pointer, pointerHandle, readMemory, writeMemory } from 'rt:ffi'
import { env } from 'rt:io'
import { load_shim } from './shim.js'

export const BT_LIBRARY = 'libdominux-bt.so.1'
export const BT_ABI_VERSION = 1

export const DXBT = Object.freeze({
  OK: 0,
  ERR: -1,
  NO_LIB: -2,
  AGAIN: -3,
  PERM: -4,
  INVALID: -5,
  UNSUPPORTED: -6,
  NO_DEVICE: -7,
  IO: -8,
  TEXT: 256,
  EVENT_RING: 256,
  EVENT_SIZE: 88,
  PROTO: Object.freeze({ L2CAP: 0, SCO: 2, RFCOMM: 3, HIDP: 6 }),
  L2CAP_CID_ATT: 4,
  SECURITY_SDP: 0,
  SECURITY_LOW: 1,
  SECURITY_MEDIUM: 2,
  SECURITY_HIGH: 3,
  SECURITY_FIPS: 4,
  WATCH_READ: 1,
  WATCH_WRITE: 2,
  WATCH_BOTH: 3,
  EVENT_READY: 1,
  EVENT_STATE: 2,
  EVENT_OVERFLOW: 3,
  EVENT_ERROR: 4,
  UHID_KIND_INPUT: 1,
})

export const BT_SYMBOLS = Object.freeze({
  abi: ['dxbt_abi', 'i32()'],
  error: ['dxbt_error', 'ptr()'],
  start: ['dxbt_start', 'i32()'],
  stop: ['dxbt_stop', 'void()'],
  fd: ['dxbt_fd', 'i32()'],
  dispatch: ['dxbt_dispatch', 'i32(i32)'],
  subscribe: ['dxbt_subscribe', 'i32(ptr,ptr)'],
  events: ['dxbt_events', 'i32(ptr,i32)'],
  watch: ['dxbt_watch', 'i32(i32,i32,i32)'],
  unwatch: ['dxbt_unwatch', 'i32(i32)'],
  mgmt_open: ['dxbt_mgmt_open', 'i32()'],
  mgmt_send: ['dxbt_mgmt_send', 'i64(ptr,i64)'],
  mgmt_recv: ['dxbt_mgmt_recv', 'i64(ptr,i64)'],
  sock_open: ['dxbt_sock_open', 'i32(i32)'],
  l2cap_bind: ['dxbt_l2cap_bind', 'i32(i32,str,i32,i32,i32)'],
  l2cap_connect: ['dxbt_l2cap_connect', 'i32(i32,str,i32,i32,i32)'],
  rfcomm_bind: ['dxbt_rfcomm_bind', 'i32(i32,str,i32)'],
  rfcomm_connect: ['dxbt_rfcomm_connect', 'i32(i32,str,i32)'],
  sco_connect: ['dxbt_sco_connect', 'i32(i32,str)'],
  accept: ['dxbt_accept', 'i32(i32)'],
  set_security: ['dxbt_set_security', 'i32(i32,i32)'],
  send: ['dxbt_send', 'i64(i32,ptr,i64)'],
  recv: ['dxbt_recv', 'i64(i32,ptr,i64)'],
  close: ['dxbt_close', 'i32(i32)'],
  set_nonblock: ['dxbt_set_nonblock', 'i32(i32)'],
  hidp_add: ['dxbt_hidp_add', 'i32(i32,i32,ptr,i64,str,i32,i32,i32,i32)'],
  hidp_del: ['dxbt_hidp_del', 'i32(str)'],
  uhid_open: ['dxbt_uhid_open', 'i32()'],
  uhid_create: ['dxbt_uhid_create', 'i32(i32,ptr,i64,str,i32,i32,i32)'],
  uhid_send: ['dxbt_uhid_send', 'i32(i32,i32,i32,ptr,i64)'],
  uhid_close: ['dxbt_uhid_close', 'i32(i32)'],
  uhid_destroy: ['dxbt_uhid_destroy', 'i32(i32)'],
  media_start: ['dxbt_media_start', 'i32(i32,i32,i32,i32,i32)'],
  media_stop: ['dxbt_media_stop', 'i32(i32)'],
  media_set_volume: ['dxbt_media_set_volume', 'i32(i32,i32)'],
  audio_caps: ['dxbt_audio_caps', 'i32()'],
  snapshot: ['dxbt_snapshot', 'i32()'],
  buffer: ['dxbt_buffer', 'ptr()'],
})

const LIBRARY_CANDIDATES = Object.freeze([
  'libdominux-bt.so.1',
  'native/libdominux-bt.so.1',
  'native/bt/libdominux-bt.so.1',
  'projects/dominux/native/libdominux-bt.so.1',
  'projects/dominux/native/bt/libdominux-bt.so.1',
])

const NULL = pointer(0)
const ERROR_BYTES = 512
const DECODER = new TextDecoder()

const the_error = (error) => error
const noop = () => {}

const read_env = (get_env, name) => {
  const value = get_env(name)
  return typeof value === 'string' && value !== '' ? value : null
}

const resolved_library = async () => {
  const layout = await import('../../tools/cli/layout.js').catch(the_error)
  if (layout instanceof Error) return null
  const dir = await layout.lib_dir().catch(the_error)
  return typeof dir === 'string' && dir !== '' ? `${dir}/${BT_LIBRARY}` : null
}

export const candidate_libraries = async ({ get_env = env } = {}) => {
  const override = read_env(get_env, 'DOMINUX_BT_LIB')
  if (override !== null) return [override]
  const dir = read_env(get_env, 'DOMINUX_NATIVE_LIB_DIR')
  const adjacent = [dir === null ? null : `${dir}/${BT_LIBRARY}`, await resolved_library()]
  return [...new Set([...adjacent, ...LIBRARY_CANDIDATES].filter((value) => typeof value === 'string' && value !== ''))]
}

const bind_symbol = (lib, [key, [name, signature]]) =>
  lib
    .symbol(name, signature)
    .catch(the_error)
    .then((symbol) =>
      symbol instanceof Error
        ? new Error(`dominux bt: cannot resolve ${name}: ${symbol.message}`)
        : [key, (...args) => symbol.call(...args)],
    )

const resolve_symbols = async (lib) => {
  const entries = await Promise.all(Object.entries(BT_SYMBOLS).map((entry) => bind_symbol(lib, entry)))
  const failed = entries.find((entry) => entry instanceof Error)
  return failed instanceof Error ? failed : Object.fromEntries(entries)
}

const parse_event = (bytes, index) => {
  const at = index * DXBT.EVENT_SIZE
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const len = Math.min(view.getUint32(at + 16, true), 64)
  return {
    kind: view.getInt32(at, true),
    fd: view.getInt32(at + 4, true),
    token: view.getInt32(at + 8, true),
    error: view.getInt32(at + 12, true),
    len,
    reserved: view.getUint32(at + 20, true),
    data: bytes.slice(at + 24, at + 24 + len),
  }
}

const as_bytes = (value) => {
  if (value instanceof Uint8Array) return value
  if (Array.isArray(value)) return Uint8Array.from(value)
  return null
}

const to_number = (value) => (typeof value === 'bigint' ? Number(value) : Number(value))

const create_adapter = (lib, calls) => {
  const error_text = async () => {
    const pointer_value = await calls.error().catch(the_error)
    if (pointer_value instanceof Error || !isPointer(pointer_value) || pointerHandle(pointer_value) === 0) return ''
    const bytes = await readMemory(pointer_value, ERROR_BYTES).catch(the_error)
    if (bytes instanceof Error) return ''
    const end = bytes.indexOf(0)
    return DECODER.decode(end < 0 ? bytes : bytes.subarray(0, end)).trim()
  }

  const failure = async (what, code) => {
    const detail = await error_text()
    const error = new Error(`dominux bt: ${what} failed (${code})${detail === '' ? '' : `: ${detail}`}`)
    error.code = code
    return error
  }

  const settle = async (promise, what) => {
    const value = await promise.catch(the_error)
    if (value instanceof Error) return value
    const code = to_number(value)
    return code < 0 ? failure(what, code) : code
  }

  const checked = async (promise, what) => {
    const value = await settle(promise, what)
    return value instanceof Error ? value : null
  }

  const with_buffer = async (bytes, fn) => {
    const data = as_bytes(bytes)
    if (data === null) return new Error('dominux bt: expected a Uint8Array')
    const shim = await load_shim().catch(the_error)
    if (shim instanceof Error) return shim
    const ptr = await shim.alloc(data.length === 0 ? 1 : data.length).catch(the_error)
    if (ptr instanceof Error) return ptr
    if (data.length > 0) {
      const wrote = await writeMemory(ptr, data).catch(the_error)
      if (wrote instanceof Error) {
        await shim.free(ptr).catch(noop)
        return wrote
      }
    }
    const result = await Promise.resolve().then(() => fn(ptr, data.length)).catch(the_error)
    await shim.free(ptr).catch(noop)
    return result
  }

  const with_output = async (capacity, fn) => {
    const size = Number(capacity)
    if (!Number.isInteger(size) || size <= 0) return new Error('dominux bt: buffer capacity must be positive')
    const shim = await load_shim().catch(the_error)
    if (shim instanceof Error) return shim
    const ptr = await shim.alloc(size).catch(the_error)
    if (ptr instanceof Error) return ptr
    const result = await Promise.resolve().then(() => fn(ptr, size)).catch(the_error)
    if (result instanceof Error) {
      await shim.free(ptr).catch(noop)
      return result
    }
    const length = to_number(result)
    if (!Number.isInteger(length) || length < 0) {
      await shim.free(ptr).catch(noop)
      return new Error('dominux bt: invalid received length')
    }
    const read = await readMemory(ptr, length).catch(the_error)
    await shim.free(ptr).catch(noop)
    return read
  }

  const stop = async () => {
    const result = await calls.stop().catch(the_error)
    return result instanceof Error ? result : null
  }

  const subscribe = async (handler) => {
    const sink = await lib.callback('void(ptr,ptr)', handler).catch(the_error)
    if (sink instanceof Error) return sink
    return checked(calls.subscribe(sink, NULL), 'subscribe')
  }

  const events = async (capacity = 32) => {
    const count = Number(capacity)
    if (!Number.isInteger(count) || count <= 0) return new Error('dominux bt: invalid event capacity')
    const shim = await load_shim().catch(the_error)
    if (shim instanceof Error) return shim
    const ptr = await shim.alloc(count * DXBT.EVENT_SIZE).catch(the_error)
    if (ptr instanceof Error) return ptr
    const total = await settle(calls.events(ptr, count), 'events')
    if (total instanceof Error) {
      await shim.free(ptr).catch(noop)
      return total
    }
    const copied = Math.min(total, count)
    const read = copied === 0 ? new Uint8Array(0) : await readMemory(ptr, copied * DXBT.EVENT_SIZE).catch(the_error)
    await shim.free(ptr).catch(noop)
    if (read instanceof Error) return read
    const list = []
    for (let index = 0; index < copied; index += 1) list.push(parse_event(read, index))
    return list
  }

  return {
    lib,
    abi: async () => {
      const value = await calls.abi().catch(the_error)
      return value instanceof Error ? value : to_number(value)
    },
    error: error_text,
    unload: () => lib.close().catch(noop),
    start: () => checked(calls.start(), 'start'),
    stop,
    fd: () => settle(calls.fd(), 'fd'),
    dispatch: (timeout_ms = 0) => settle(calls.dispatch(Number(timeout_ms)), 'dispatch'),
    subscribe,
    events,
    watch: (fd, token, kind) => checked(calls.watch(fd, token, kind), 'watch'),
    unwatch: (token) => checked(calls.unwatch(token), 'unwatch'),
    mgmt_open: () => settle(calls.mgmt_open(), 'mgmt open'),
    mgmt_send: (frame) => with_buffer(frame, (ptr, len) => settle(calls.mgmt_send(ptr, BigInt(len)), 'mgmt send')),
    mgmt_recv: (capacity = 4096) =>
      with_output(capacity, (ptr, cap) => settle(calls.mgmt_recv(ptr, BigInt(cap)), 'mgmt recv')),
    sock_open: (type) => settle(calls.sock_open(type), 'socket open'),
    l2cap_bind: (fd, address, address_type, psm, cid = 0) =>
      checked(calls.l2cap_bind(fd, String(address), address_type, psm, cid), 'l2cap bind'),
    l2cap_connect: (fd, address, address_type, psm, cid = 0) =>
      checked(calls.l2cap_connect(fd, String(address), address_type, psm, cid), 'l2cap connect'),
    rfcomm_bind: (fd, address, channel) => checked(calls.rfcomm_bind(fd, String(address), channel), 'rfcomm bind'),
    rfcomm_connect: (fd, address, channel) =>
      checked(calls.rfcomm_connect(fd, String(address), channel), 'rfcomm connect'),
    sco_connect: (fd, address) => checked(calls.sco_connect(fd, String(address)), 'sco connect'),
    accept: (fd) => settle(calls.accept(fd), 'accept'),
    set_security: (fd, level) => checked(calls.set_security(fd, level), 'set security'),
    send: (fd, bytes) => with_buffer(bytes, (ptr, len) => settle(calls.send(fd, ptr, BigInt(len)), 'send')),
    recv: (fd, capacity = 4096) =>
      with_output(capacity, (ptr, cap) => settle(calls.recv(fd, ptr, BigInt(cap)), 'recv')),
    close: (fd) => checked(calls.close(fd), 'close'),
    set_nonblock: (fd) => checked(calls.set_nonblock(fd), 'set nonblock'),
    hidp_add: (ctrl_fd, intr_fd, descriptor, options = {}) =>
      with_buffer(descriptor, (ptr, len) =>
        checked(
          calls.hidp_add(
            ctrl_fd,
            intr_fd,
            ptr,
            BigInt(len),
            String(options.name ?? ''),
            options.vendor ?? 0,
            options.product ?? 0,
            options.version ?? 0,
            options.subclass ?? 0,
          ),
          'hidp add',
        ),
      ),
    hidp_del: (address) => checked(calls.hidp_del(String(address)), 'hidp del'),
    uhid_open: () => settle(calls.uhid_open(), 'uhid open'),
    uhid_create: (fd, descriptor, options = {}) =>
      with_buffer(descriptor, (ptr, len) =>
        checked(
          calls.uhid_create(
            fd,
            ptr,
            BigInt(len),
            String(options.name ?? ''),
            options.vendor ?? 0,
            options.product ?? 0,
            options.bus ?? 0,
          ),
          'uhid create',
        ),
      ),
    uhid_send: (fd, kind, report_id, data) =>
      with_buffer(data, (ptr, len) =>
        checked(calls.uhid_send(fd, kind, report_id, ptr, BigInt(len)), 'uhid send'),
      ),
    uhid_close: (fd) => checked(calls.uhid_close(fd), 'uhid close'),
    uhid_destroy: (fd) => checked(calls.uhid_destroy(fd), 'uhid destroy'),
    media_start: (token, ring_fd, direction, rate, channels) =>
      checked(calls.media_start(token, ring_fd, direction, rate, channels), 'media start'),
    media_stop: (token) => checked(calls.media_stop(token), 'media stop'),
    media_set_volume: (token, milli) => checked(calls.media_set_volume(token, milli), 'media volume'),
    audio_caps: () => settle(calls.audio_caps(), 'audio caps'),
    snapshot: () => settle(calls.snapshot(), 'snapshot'),
    buffer: async () => {
      const value = await calls.buffer().catch(the_error)
      if (value instanceof Error) return value
      return isPointer(value) && pointerHandle(value) !== 0 ? value : new Error('dominux bt: null buffer pointer')
    },
  }
}

export const open_bt_backend = async ({ library = null, get_env = env, load = dlopen } = {}) => {
  const candidates = library !== null ? [library] : await candidate_libraries({ get_env })
  let lib = null
  for (const candidate of candidates) {
    if (lib !== null) break
    const opened = await Promise.resolve().then(() => load(candidate)).catch(the_error)
    if (!(opened instanceof Error) && opened !== null && opened !== undefined) lib = opened
  }
  if (lib === null) return null
  const calls = await resolve_symbols(lib)
  if (calls instanceof Error) {
    await lib.close().catch(noop)
    return calls
  }
  const abi = await calls.abi().catch(the_error)
  if (abi instanceof Error) {
    await lib.close().catch(noop)
    return abi
  }
  if (to_number(abi) !== BT_ABI_VERSION) {
    await lib.close().catch(noop)
    return new Error(`dominux bt: ABI mismatch: library ${to_number(abi)}, expected ${BT_ABI_VERSION}`)
  }
  return create_adapter(lib, calls)
}
