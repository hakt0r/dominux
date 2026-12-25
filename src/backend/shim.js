// shim — the only consumer of libdominux.so.1. Every wrapper is typed 1:1 with
// the exported C surface; sizes and offsets are i64 so pointers stay exact.

import { dlopen, pointer, isPointer, pointerHandle, readMemory, writeMemory } from 'rt:ffi'
import { env } from 'rt:io'
import { Command } from 'rt:process'

export const NULL = pointer(0)
const MAX_CSTRING = 4096

const SYMBOLS = Object.freeze({
  alloc: ['dx_alloc', 'ptr(i64)'],
  free: ['dx_free', 'void(ptr)'],
  mmap: ['dx_mmap', 'ptr(i64, i32, i32, i32, i64)'],
  munmap: ['dx_munmap', 'i32(ptr, i64)'],
  shmat_flags: ['dx_shmat_flags', 'ptr(i32, i32)'],
  shmdt: ['dx_shmdt', 'i32(ptr)'],
  shm_size: ['dx_shm_size', 'i64(i32)'],
  shm_new: ['dx_shm_new', 'i32(i64)'],
  shm_free: ['dx_shm_free', 'i32(i32)'],
  ptr_offset: ['dx_ptr_offset', 'ptr(ptr, i64)'],
  fd_size: ['dx_fd_size', 'i64(i32)'],
  memfd_create: ['dx_memfd_create', 'i32(str, i64)'],
  dup: ['dx_dup', 'i32(i32)'],
  shmfence_trigger: ['dx_shmfence_trigger', 'i32(ptr)'],
  shmfence_reset: ['dx_shmfence_reset', 'i32(ptr)'],
  shmfence_query: ['dx_shmfence_query', 'i32(ptr)'],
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
  connect_unix: ['dx_connect_unix', 'i32(str)'],
  socket_tcp: ['dx_socket_tcp', 'i32()'],
  bind_tcp: ['dx_bind_tcp', 'i32(i32, i32)'],
  set_nodelay: ['dx_set_nodelay', 'i32(i32)'],
  peer_addr: ['dx_peer_addr', 'i32(i32, ptr, i64)'],
  listen: ['dx_listen', 'i32(i32, i32)'],
  accept: ['dx_accept', 'i32(i32)'],
  set_nonblock: ['dx_set_nonblock', 'i32(i32)'],
  set_timeout: ['dx_set_timeout', 'i32(i32, i32)'],
  recv: ['dx_recv', 'i64(i32, ptr, i64)'],
  send: ['dx_send', 'i64(i32, ptr, i64)'],
  recv_fds: ['dx_recv_fds', 'i64(i32, ptr, i64, ptr, i32)'],
  send_fds: ['dx_send_fds', 'i64(i32, ptr, i64, ptr, i32)'],
  poll: ['dx_poll', 'i32(ptr, i64, i32)'],
  getpid: ['dx_getpid', 'i32()'],
  errno: ['dx_errno', 'i32()'],
  strerror: ['dx_strerror', 'ptr(i32)'],
  popup_open: ['dx_popup_open', 'i32(str, i32, i32, i32, i32)'],
  popup_update: ['dx_popup_update', 'i32(str)'],
  popup_move: ['dx_popup_move', 'i32(i32, i32, i32, i32)'],
  popup_eval: ['dx_popup_eval', 'i32(str)'],
  popup_prefetch: ['dx_popup_prefetch', 'i32(str, i32, i32)'],
  popup_grab: ['dx_popup_grab', 'i32(i32)'],
  popup_show: ['dx_popup_show', 'i32()'],
  popup_close: ['dx_popup_close', 'i32()'],
  popup_poll: ['dx_popup_poll', 'i32(ptr, i32)'],
  popup_frame: ['dx_popup_frame', 'i32(ptr, i32, ptr)'],
  popup_alive: ['dx_popup_alive', 'i32()'],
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
  shmat_flags: (shmid, flags) => call.shmat_flags(shmid, flags),
  shmdt: (ptr) => call.shmdt(ptr),
  shm_size: async (shmid) => as_number(await call.shm_size(shmid)),
  shm_new: async (size) => as_number(await call.shm_new(to_i64(size))),
  shm_free: (shmid) => call.shm_free(shmid),
  ptr_offset: (ptr, offset) => call.ptr_offset(ptr, to_i64(offset)),
  fd_size: async (fd) => as_number(await call.fd_size(fd)),
  memfd_create: (name, size) => call.memfd_create(name, to_i64(size)),
  dup: (fd) => call.dup(fd),
  shmfence_trigger: (ptr) => call.shmfence_trigger(ptr),
  shmfence_reset: (ptr) => call.shmfence_reset(ptr),
  shmfence_query: (ptr) => call.shmfence_query(ptr),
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
  connect_unix: (path) => call.connect_unix(path),
  socket_tcp: () => call.socket_tcp(),
  bind_tcp: (fd, port) => call.bind_tcp(fd, port),
  set_nodelay: (fd) => call.set_nodelay(fd),
  peer_addr: async (fd, ptr, len) => as_number(await call.peer_addr(fd, ptr, to_i64(len))),
  listen: (fd, backlog) => call.listen(fd, backlog),
  accept: (fd) => call.accept(fd),
  set_nonblock: (fd) => call.set_nonblock(fd),
  set_timeout: (fd, milliseconds) => call.set_timeout(fd, milliseconds),
  recv: async (fd, ptr, n) => as_number(await call.recv(fd, ptr, to_i64(n))),
  send: async (fd, ptr, n) => as_number(await call.send(fd, ptr, to_i64(n))),
  recv_fds: async (fd, ptr, n, fds, max) => as_number(await call.recv_fds(fd, ptr, to_i64(n), fds, max)),
  send_fds: async (fd, ptr, n, fds, count) => as_number(await call.send_fds(fd, ptr, to_i64(n), fds, count)),
  poll: (fdsPtr, nfds, timeout) => call.poll(fdsPtr, to_i64(nfds), timeout),
  errno: () => call.errno(),
  strerror: async (err) => cstring(await call.strerror(err)),
  getpid: () => call.getpid(),
  popup_open: (document, x, y, width, height) => call.popup_open(document, x, y, width, height),
  popup_update: (document) => call.popup_update(document),
  popup_move: (x, y, width, height) => call.popup_move(x, y, width, height),
  popup_eval: (script) => call.popup_eval(script),
  popup_prefetch: (document, width, height) => call.popup_prefetch(document, width, height),
  popup_grab: (enable) => call.popup_grab(enable ? 1 : 0),
  popup_show: () => call.popup_show(),
  popup_close: () => call.popup_close(),
  popup_poll: (buffer, capacity) => call.popup_poll(buffer, capacity),
  popup_frame: (buffer, capacity, meta) => call.popup_frame(buffer, capacity, meta),
  popup_alive: () => call.popup_alive(),
})

const LIBRARY_CANDIDATES = ['libdominux.so.1', 'native/libdominux.so.1', 'projects/dominux/native/libdominux.so.1']
const LIBRARY_NAME = 'libdominux.so.1'

const the_error = (error) => error

const executable = async () => {
  const result = await new Command('sh', {
    args: ['-c', 'readlink -f /proc/$PPID/exe'],
    stdout: { encoding: 'utf8' },
  }).output().catch(the_error)
  if (result instanceof Error || !result.success) return null
  const path = String(result.stdout ?? '').trim()
  return path === '' ? null : path
}

const installed_library = async () => {
  const exe = await executable()
  if (exe === null) return null
  const root = exe.replace(/\/bin\/[^/]+$/, '')
  return root === exe ? null : `${root}/lib/${LIBRARY_NAME}`
}

// A compiled install keeps the native libraries in its version tree, not next to
// the cwd: let the CLI's resolver materialise them from the embedded assets and
// hand back the directory, so `dominux bar` works from any directory.
const resolved_library = async () => {
  const layout = await import('../../tools/cli/layout.js').catch(the_error)
  if (layout instanceof Error) return null
  const dir = await layout.lib_dir().catch(the_error)
  return typeof dir === 'string' && dir !== '' ? `${dir}/${LIBRARY_NAME}` : null
}

const open_library = async () => {
  const installed = await installed_library()
  const resolved = await resolved_library()
  const candidates = [env('DOMINUX_SHIM'), installed, resolved, ...LIBRARY_CANDIDATES].filter(Boolean)
  let failure = null
  const remember = (error) => (failure = error, null)
  for (const candidate of candidates) {
    const library = await dlopen(candidate).catch(remember)
    if (library !== null) return library
  }
  throw failure
}

const open_shim = async () => {
  const lib = await open_library()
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
