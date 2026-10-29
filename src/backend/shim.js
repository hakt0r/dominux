// shim — the only consumer of libdominux.so.1. Every wrapper is typed 1:1 with
// native/dominux_shim.h; sizes and offsets are i64 so pointers stay exact.

import { dlopen, pointer, isPointer, pointerHandle, readMemory, writeMemory } from 'rt:ffi'

export const NULL = pointer(0)
const MAX_CSTRING = 4096

const SYMBOLS = Object.freeze({
  alloc: ['dx_alloc', 'ptr(i64)'],
  free: ['dx_free', 'void(ptr)'],
  mmap: ['dx_mmap', 'ptr(i64, i32, i32, i32, i64)'],
  munmap: ['dx_munmap', 'i32(ptr, i64)'],
  shmat: ['dx_shmat', 'ptr(i32)'],
  poke_ptr: ['dx_poke_ptr', 'i32(ptr, i64, ptr)'],
  peek_ptr: ['dx_peek_ptr', 'ptr(ptr, i64)'],
  open: ['dx_open', 'i32(str, i32, i32)'],
  close: ['dx_close', 'i32(i32)'],
  read: ['dx_read', 'i64(i32, ptr, i64)'],
  write: ['dx_write', 'i64(i32, ptr, i64)'],
  ioctl: ['dx_ioctl', 'i32(i32, i64, ptr)'],
  open_card: ['dx_open_card', 'i32(str)'],
  socket_unix: ['dx_socket_unix', 'i32()'],
  bind_unix: ['dx_bind_unix', 'i32(i32, str, i32)'],
  listen: ['dx_listen', 'i32(i32, i32)'],
  accept: ['dx_accept', 'i32(i32)'],
  set_nonblock: ['dx_set_nonblock', 'i32(i32)'],
  recv: ['dx_recv', 'i64(i32, ptr, i64)'],
  send: ['dx_send', 'i64(i32, ptr, i64)'],
  recv_fds: ['dx_recv_fds', 'i64(i32, ptr, i64, ptr, i32)'],
  send_fds: ['dx_send_fds', 'i64(i32, ptr, i64, ptr, i32)'],
  poll: ['dx_poll', 'i32(ptr, i64, i32)'],
  getpid: ['dx_getpid', 'i32()'],
  errno: ['dx_errno', 'i32()'],
  strerror: ['dx_strerror', 'ptr(i32)'],
})

let loading = null

const to_i64 = (value) => (typeof value === 'bigint' ? value : BigInt(Math.trunc(value)))
const as_number = (value) => Number(value)

export const is_null = (value) => !isPointer(value) || pointerHandle(value) === 0

export const read_bytes = (ptr, len) => readMemory(ptr, len)
export const write_bytes = (ptr, bytes) => writeMemory(ptr, bytes)

export const cstring = async (ptr) => {
  const bytes = await readMemory(ptr, MAX_CSTRING)
  const end = bytes.indexOf(0)
  return new TextDecoder().decode(end < 0 ? bytes : bytes.subarray(0, end))
}

const bind = (lib, [key, [name, signature]]) =>
  lib
    .symbol(name, signature)
    .catch((error) => {
      throw new Error(`dominux shim: cannot resolve ${name}: ${error.message}`)
    })
    .then((symbol) => [key, symbol])

const wrapper = (call) => ({
  alloc: (n) => call.alloc(to_i64(n)),
  free: (ptr) => call.free(ptr),
  mmap: async (len, prot, flags, fd, off) => {
    const mapped = await call.mmap(to_i64(len), prot, flags, fd, to_i64(off))
    return is_null(mapped) ? null : mapped
  },
  munmap: (ptr, len) => call.munmap(ptr, to_i64(len)),
  poke_ptr: async (base, offset, value) => as_number(await call.poke_ptr(base, to_i64(offset), value)),
  peek_ptr: async (base, offset) => call.peek_ptr(base, to_i64(offset)),
  open: (path, flags, mode) => call.open(path, flags, mode),
  close: (fd) => call.close(fd),
  read: async (fd, ptr, n) => as_number(await call.read(fd, ptr, to_i64(n))),
  write: async (fd, ptr, n) => as_number(await call.write(fd, ptr, to_i64(n))),
  ioctl: (fd, request, ptr) => call.ioctl(fd, to_i64(request), ptr),
  open_card: (path) => call.open_card(path),
  socket_unix: () => call.socket_unix(),
  bind_unix: (fd, path, mode) => call.bind_unix(fd, path, mode),
  listen: (fd, backlog) => call.listen(fd, backlog),
  accept: (fd) => call.accept(fd),
  set_nonblock: (fd) => call.set_nonblock(fd),
  recv: async (fd, ptr, n) => as_number(await call.recv(fd, ptr, to_i64(n))),
  send: async (fd, ptr, n) => as_number(await call.send(fd, ptr, to_i64(n))),
  recv_fds: async (fd, ptr, n, fds, max) => as_number(await call.recv_fds(fd, ptr, to_i64(n), fds, max)),
  send_fds: async (fd, ptr, n, fds, count) => as_number(await call.send_fds(fd, ptr, to_i64(n), fds, count)),
  poll: (fdsPtr, nfds, timeout) => call.poll(fdsPtr, to_i64(nfds), timeout),
  errno: () => call.errno(),
  strerror: async (err) => cstring(await call.strerror(err)),
  getpid: () => call.getpid(),
})

const open_shim = async () => {
  const lib = await dlopen('libdominux.so.1')
  const entries = await Promise.all(Object.entries(SYMBOLS).map((entry) => bind(lib, entry)))
  const call = Object.fromEntries(entries.map(([key, symbol]) => [key, (...args) => symbol.call(...args)]))
  return { lib, ...wrapper(call), read_bytes, write_bytes, cstring }
}

export const load_shim = () => {
  if (loading === null) {
    loading = open_shim().catch((error) => {
      loading = null
      throw error
    })
  }
  return loading
}
