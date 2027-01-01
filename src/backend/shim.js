import { isPointer, pointer, pointerHandle, readMemory, writeMemory } from 'rt:ffi'
import { open_native } from './native.js'
import { call_popup } from './popup.js'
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
  peer_cred: ['dx_peer_cred', 'i32(i32, ptr, ptr, ptr)'],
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
  ioctl_val: ['dx_ioctl_val', 'i32(i32, i64, i64)'],
  open_card: ['dx_open_card', 'i32(str)'],
  set_nonblock: ['dx_set_nonblock', 'i32(i32)'],
  errno: ['dx_errno', 'i32()'],
  strerror: ['dx_strerror', 'ptr(i32)'],
})
let loading = null
const to_i64 = (value) => (typeof value === 'bigint' ? value : BigInt(Math.trunc(value)))
const as_number = (value) => Number(value)
export const is_null = (value) => !isPointer(value) || pointerHandle(value) === 0
export const read_bytes = (ptr, len) => readMemory(ptr, len), write_bytes = (ptr, bytes) => writeMemory(ptr, bytes)
export const cstring = async (ptr) => {
  const bytes = await readMemory(ptr, MAX_CSTRING)
  const end = bytes.indexOf(0)
  return new TextDecoder().decode(end < 0 ? bytes : bytes.subarray(0, end))
}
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
  peer_cred: (fd, pid_ptr, uid_ptr, gid_ptr) => call.peer_cred(fd, pid_ptr, uid_ptr, gid_ptr),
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
  ioctl_val: (fd, request, value) => call.ioctl_val(fd, to_i64(request), to_i64(value)),
  open_card: (path) => call.open_card(path),
  set_nonblock: (fd) => call.set_nonblock(fd),
  errno: () => call.errno(),
  strerror: async (err) => cstring(await call.strerror(err)),
  popup_open: (document, x, y, width, height) => popup_call('popup_open', [document, x, y, width, height]),
  popup_update: (document) => popup_call('popup_update', [document]),
  popup_move: (x, y, width, height) => popup_call('popup_move', [x, y, width, height]),
  popup_eval: (script) => popup_call('popup_eval', [script]),
  popup_prefetch: (document, width, height) => popup_call('popup_prefetch', [document, width, height]),
  popup_grab: (enable) => popup_call('popup_grab', [enable]),
  popup_show: () => popup_call('popup_show', []),
  popup_close: () => popup_call('popup_close', []),
  popup_poll: (buffer, capacity) => popup_call('popup_poll', [buffer, capacity]),
  popup_frame: (buffer, capacity, meta) => popup_call('popup_frame', [buffer, capacity, meta]),
  popup_alive: () => popup_call('popup_alive', []),
  popup_event_fd: () => popup_call('popup_event_fd', []),
  popup_fd: () => popup_call('popup_fd', []),
})
const LIBRARY_NAME = 'libdominux.so.1', LIBRARY_ALIASES = Object.freeze(['libdominux.so']), popup_call = call_popup
const open_shim = async () => {
  const opened = await open_native(LIBRARY_NAME, { env: 'DOMINUX_SHIM', aliases: LIBRARY_ALIASES, symbols: SYMBOLS })
  if (opened instanceof Error) throw opened
  return { lib: opened.lib, ...wrapper(opened.symbols), read_bytes, write_bytes, cstring }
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
export { noop, the_error, the_null } from '../async.js'
