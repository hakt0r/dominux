// netlink-libc — the rt:ffi transport behind the NETLINK_KOBJECT_UEVENT
// listener. Kept separate so the listener logic stays pure and testable.

import { dlopen, isPointer, pointerHandle, readMemory, writeMemory } from 'rt:ffi'
import {
  AF_NETLINK,
  MSG_DONTWAIT,
  NETLINK_KOBJECT_UEVENT,
  RECV_BUFFER_BYTES,
  SOCK_DGRAM,
  UEVENT_GROUP,
  encode_sockaddr_nl,
} from './netlink.js'

const LIBC = 'libc.so.6'
const EAGAIN = 11
const EWOULDBLOCK = 11

const the_error = (error) => error
const noop = () => {}
const decoder = new TextDecoder()
const is_null = (value) => !isPointer(value) || pointerHandle(value) === 0

const SYMBOLS = Object.freeze({
  socket: 'i32(i32,i32,i32)',
  bind: 'i32(i32,ptr,i32)',
  recv: 'i64(i32,ptr,i64,i32)',
  close: 'i32(i32)',
  malloc: 'ptr(i64)',
  free: 'void(ptr)',
  errno_location: 'ptr()',
  strerror: 'ptr(i32)',
})

const resolve_calls = async (lib) => {
  const entries = await Promise.all(Object.entries(SYMBOLS).map(async ([name, signature]) => {
    const symbol = await lib.symbol(name === 'errno_location' ? '__errno_location' : name, signature).catch(the_error)
    return [name, symbol]
  }))
  const failed = entries.find(([, symbol]) => symbol instanceof Error)
  if (failed !== undefined) throw failed[1]
  return Object.fromEntries(entries)
}

const errno_of = async (calls) => {
  const ptr = await calls.errno_location.call().catch(() => null)
  if (ptr === null || is_null(ptr)) return -1
  const bytes = await readMemory(ptr, 4).catch(() => null)
  return bytes === null ? -1 : new DataView(bytes.buffer, bytes.byteOffset, 4).getInt32(0, true)
}

const strerror_text = async (calls, code) => {
  const ptr = await calls.strerror.call(code).catch(() => null)
  if (ptr === null || is_null(ptr)) return `errno ${code}`
  const bytes = await readMemory(ptr, 128).catch(() => null)
  if (bytes === null) return `errno ${code}`
  const end = bytes.indexOf(0)
  return decoder.decode(end < 0 ? bytes : bytes.subarray(0, end))
}

const current_error = async (calls, label) => {
  const code = await errno_of(calls)
  return new Error(`${label}: ${await strerror_text(calls, code)} (errno ${code})`)
}

const free_state = async (state) => {
  const calls = state.calls
  if (calls !== null) {
    if (state.buffer !== null && !is_null(state.buffer)) await calls.free.call(state.buffer).catch(noop)
    if (state.address !== null && !is_null(state.address)) await calls.free.call(state.address).catch(noop)
  }
  state.buffer = null
  state.address = null
  if (state.lib !== null) await state.lib.close().catch(noop)
  state.lib = null
  state.calls = null
}

export const create_libc_transport = ({
  load = dlopen,
  library = LIBC,
  groups = UEVENT_GROUP,
  pid = 0,
  capacity = RECV_BUFFER_BYTES,
} = {}) => {
  const state = { lib: null, calls: null, fd: -1, buffer: null, address: null }
  const open = async () => {
    const lib = await load(library).catch(the_error)
    if (lib instanceof Error) return lib
    const calls = await resolve_calls(lib).catch(the_error)
    if (calls instanceof Error) {
      await lib.close().catch(noop)
      return calls
    }
    const fd = Number(await calls.socket.call(AF_NETLINK, SOCK_DGRAM, NETLINK_KOBJECT_UEVENT))
    if (fd < 0) {
      const error = await current_error(calls, 'uevent: socket(AF_NETLINK)')
      await lib.close().catch(noop)
      return error
    }
    state.lib = lib
    state.calls = calls
    state.fd = fd
    return fd
  }
  const bind = async (fd) => {
    const calls = state.calls
    if (calls === null) return new Error('uevent: transport is not open')
    const bytes = encode_sockaddr_nl({ pid, groups })
    const ptr = await calls.malloc.call(BigInt(bytes.length)).catch(the_error)
    if (ptr instanceof Error || is_null(ptr)) return new Error('uevent: malloc failed')
    await writeMemory(ptr, bytes)
    const rc = Number(await calls.bind.call(fd, ptr, bytes.length))
    state.address = ptr
    if (rc < 0) return current_error(calls, 'uevent: bind(AF_NETLINK)')
    return null
  }
  const recv = async (fd) => {
    const calls = state.calls
    if (calls === null) return new Error('uevent: transport is not open')
    if (state.buffer === null) {
      const ptr = await calls.malloc.call(BigInt(capacity)).catch(the_error)
      if (ptr instanceof Error || is_null(ptr)) return new Error('uevent: malloc failed')
      state.buffer = ptr
    }
    const got = Number(await calls.recv.call(fd, state.buffer, BigInt(capacity), MSG_DONTWAIT))
    if (got === 0) return null
    if (got < 0) {
      const code = await errno_of(calls)
      if (code === EAGAIN || code === EWOULDBLOCK) return null
      return current_error(calls, 'uevent: recv')
    }
    return readMemory(state.buffer, got)
  }
  const close = async (fd) => {
    const calls = state.calls
    if (calls !== null && Number.isInteger(fd) && fd >= 0) await calls.close.call(fd).catch(noop)
    state.fd = -1
    await free_state(state)
    return null
  }
  return { open, bind, recv, close, fd: () => state.fd }
}
