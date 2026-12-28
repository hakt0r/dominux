import { attempt } from '../async.js'
import { mkdir } from 'rt:io'
import { split_segments } from './segments.js'
import { delay } from './time.js'
const EAGAIN = 11
const EINTR = 4
const POLLIN = 1
const POLLOUT = 4
const POLL_EVENTS_BYTES = 8
const DEFAULT_READ_CHUNK = 65536
const MAX_ANCILLARY_FDS = 2
const REQUIRED = [
  'alloc',
  'free',
  'read_bytes',
  'write_bytes',
  'socket_unix',
  'bind_unix',
  'listen',
  'accept',
  'set_nonblock',
  'recv',
  'recv_fds',
  'send',
  'send_fds',
  'close',
  'errno',
  'strerror',
]
const invoke = (shim, name, ...args) => attempt(() => shim[name](...args))
const errno_detail = async (shim) => {
  const errno = await invoke(shim, 'errno')
  if (typeof errno !== 'number' || errno < 0) return 'unknown error'
  const text = await invoke(shim, 'strerror', errno)
  return text instanceof Error ? `errno ${errno}` : String(text)
}
const alloc_pointers = async (shim, pointers, count) => {
  for (let index = 0; index < count; index += 1) {
    const pointer = await invoke(shim, 'alloc', 4)
    if (pointer instanceof Error) return pointer
    pointers.push(pointer)
  }
  return null
}
const free_pointers = async (shim, pointers) => {
  for (const pointer of pointers) await invoke(shim, 'free', pointer)
}
export const create_shim_transport = async (options = {}) => {
  const module = options.shim ?? await attempt(() => import('../backend/shim.js'))
  if (module instanceof Error) return module
  const shim = options.shim !== undefined ? options.shim : await attempt(() => module.load_shim())
  if (shim instanceof Error) return shim
  const missing = REQUIRED.filter((name) => typeof shim[name] !== 'function')
  if (missing.length > 0) return new Error(`audio: shim transport missing ${missing.join(', ')}`)
  const listeners = new Map()
  let next_id = 1
  const peer_uid_of = async (fd) => {
    if (typeof shim.peer_cred !== 'function') return null
    const pointers = []
    const allocated = await alloc_pointers(shim, pointers, 3)
    const rc = allocated instanceof Error
      ? allocated
      : await invoke(shim, 'peer_cred', fd, pointers[0], pointers[1], pointers[2])
    const bytes = rc instanceof Error || rc < 0 ? null : await invoke(shim, 'read_bytes', pointers[1], 4)
    await free_pointers(shim, pointers)
    if (bytes === null || bytes instanceof Error) return null
    return new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true)
  }
  const listen = async (name, listen_options = {}) => {
    const existing = listeners.get(name)
    if (existing !== undefined && !existing.closed) return existing.id
    if (Number.isInteger(listen_options.fd) && listen_options.fd >= 0) {
      const fd = listen_options.fd
      listeners.set(name, { id: `${name}:${fd}`, name, fd, owned: false, closed: false })
      await invoke(shim, 'set_nonblock', fd)
      return `${name}:${fd}`
    }
    if (typeof listen_options.path !== 'string' || listen_options.path === '') {
      return new Error(`audio: listener ${name} has neither fd nor path`)
    }
    const fd = await invoke(shim, 'socket_unix')
    if (fd instanceof Error) return fd
    if (fd < 0) return new Error(`audio: socket(UNIX) failed: ${await errno_detail(shim)}`)
    const cut = listen_options.path.lastIndexOf('/')
    if (cut > 0) await attempt(() => mkdir(listen_options.path.slice(0, cut)))
    const bound = await invoke(shim, 'bind_unix', fd, listen_options.path, listen_options.mode ?? 0o600)
    if (bound instanceof Error || bound < 0) {
      await invoke(shim, 'close', fd)
      return new Error(`audio: bind ${listen_options.path} failed: ${await errno_detail(shim)}`)
    }
    const listening = await invoke(shim, 'listen', fd, listen_options.backlog ?? 64)
    if (listening instanceof Error || listening < 0) {
      await invoke(shim, 'close', fd)
      return new Error(`audio: listen ${listen_options.path} failed: ${await errno_detail(shim)}`)
    }
    await invoke(shim, 'set_nonblock', fd)
    const id = `${name}:${fd}`
    listeners.set(name, { id, name, fd, owned: true, closed: false })
    return id
  }
  const listener_by_id = (id) => {
    for (const listener of listeners.values()) if (listener.id === id) return listener
    return null
  }
  const accept = async (listener_id) => {
    const listener = listener_by_id(listener_id)
    if (listener === null || listener.closed) return null
    const fd = await invoke(shim, 'accept', listener.fd)
    if (fd instanceof Error) return fd
    if (fd < 0) {
      const errno = await invoke(shim, 'errno')
      if (errno === EAGAIN || errno === EINTR) return null
      return new Error(`audio: accept failed: ${await errno_detail(shim)}`)
    }
    await invoke(shim, 'set_nonblock', fd)
    const peer_uid = await peer_uid_of(fd)
    return { kind: 'shim', fd, id: next_id++, peer_uid }
  }
  const read = async (handle, max) => {
    const size = Math.max(1, Math.min(max, DEFAULT_READ_CHUNK))
    const buffer = await invoke(shim, 'alloc', size)
    if (buffer instanceof Error) return buffer
    const fds_ptr = await invoke(shim, 'alloc', MAX_ANCILLARY_FDS * 4)
    if (fds_ptr instanceof Error) {
      await invoke(shim, 'free', buffer)
      return fds_ptr
    }
    const free_all = async () => {
      await invoke(shim, 'free', buffer)
      await invoke(shim, 'free', fds_ptr)
    }
    const got = await invoke(shim, 'recv_fds', handle.fd, buffer, size, fds_ptr, MAX_ANCILLARY_FDS)
    if (got instanceof Error) {
      await free_all()
      return got
    }
    if (got < 0) {
      const errno = await invoke(shim, 'errno')
      await free_all()
      if (errno === EAGAIN || errno === EINTR) return null
      return new Error(`audio: recv failed: ${await errno_detail(shim)}`)
    }
    if (got === 0) {
      await free_all()
      return { eof: true }
    }
    const bytes = await shim.read_bytes(buffer, got)
    const fd_bytes = await shim.read_bytes(fds_ptr, MAX_ANCILLARY_FDS * 4)
    await free_all()
    return { bytes: bytes instanceof Error ? new Uint8Array(0) : bytes, fds: decode_fds(fd_bytes) }
  }
  const send_loop = async (fd, pointer, length, start = 0) => {
    let written = start
    while (written < length) {
      const at = await invoke(shim, 'ptr_offset', pointer, written)
      if (at instanceof Error) return at
      const got = await invoke(shim, 'send', fd, at, length - written)
      if (got instanceof Error) return got
      if (got === 0) return written
      if (got < 0) {
        const errno = await invoke(shim, 'errno')
        if (errno === EAGAIN || errno === EINTR) return written
        return new Error(`audio: send failed: ${await errno_detail(shim)}`)
      }
      written += got
    }
    return written
  }
  const send_plain = async (fd, bytes) => {
    if (bytes.length === 0) return 0
    const pointer = await invoke(shim, 'alloc', bytes.length)
    if (pointer instanceof Error) return pointer
    const written = await attempt(() => shim.write_bytes(pointer, bytes))
    if (written instanceof Error) {
      await invoke(shim, 'free', pointer)
      return written
    }
    const total = await send_loop(fd, pointer, bytes.length)
    await invoke(shim, 'free', pointer)
    return total
  }
  const send_with_fds = async (fd, bytes, fds) => {
    if (bytes.length === 0 || fds.length === 0) return send_plain(fd, bytes)
    const pointer = await invoke(shim, 'alloc', bytes.length)
    if (pointer instanceof Error) return pointer
    const fds_ptr = await invoke(shim, 'alloc', fds.length * 4)
    if (fds_ptr instanceof Error) {
      await invoke(shim, 'free', pointer)
      return fds_ptr
    }
    const fd_bytes = encode_fds(fds)
    await attempt(() => shim.write_bytes(pointer, bytes))
    await attempt(() => shim.write_bytes(fds_ptr, fd_bytes))
    const got = await invoke(shim, 'send_fds', fd, pointer, bytes.length, fds_ptr, fds.length)
    await invoke(shim, 'free', fds_ptr)
    if (got instanceof Error) {
      await invoke(shim, 'free', pointer)
      return got
    }
    if (got < 0) {
      const errno = await invoke(shim, 'errno')
      await invoke(shim, 'free', pointer)
      if (errno === EAGAIN || errno === EINTR) return 0
      return new Error(`audio: send failed: ${await errno_detail(shim)}`)
    }
    const rest = got < bytes.length ? await send_loop(fd, pointer, bytes.length, got) : 0
    await invoke(shim, 'free', pointer)
    return got + rest
  }
  const write = async (handle, bytes, ancillaries = []) => {
    if (bytes.length === 0) return 0
    let total = 0
    for (const segment of split_segments(bytes, ancillaries)) {
      if (segment.bytes.length === 0) continue
      const got = segment.fds.length > 0
        ? await send_with_fds(handle.fd, segment.bytes, segment.fds)
        : await send_plain(handle.fd, segment.bytes)
      if (got instanceof Error) return got
      total += got
      if (got < segment.bytes.length) return total
    }
    return total
  }
  const close = async (handle) => (handle === null || handle === undefined ? null : invoke(shim, 'close', handle.fd))
  const close_listener = async (listener_id) => {
    const listener = listener_by_id(listener_id)
    if (listener === null || listener.closed) return null
    listener.closed = true
    if (listener.owned) await invoke(shim, 'close', listener.fd)
    return null
  }
  const poll = async (timeout_ms) => {
    const fds = [...listeners.values()].filter((listener) => !listener.closed).map((listener) => listener.fd)
    if (typeof shim.poll !== 'function' || fds.length === 0) {
      await delay(Math.max(0, timeout_ms))
      return false
    }
    const pointer = await invoke(shim, 'alloc', fds.length * POLL_EVENTS_BYTES)
    if (pointer instanceof Error) return false
    const bytes = new Uint8Array(fds.length * POLL_EVENTS_BYTES)
    const view = new DataView(bytes.buffer)
    fds.forEach((fd, index) => {
      view.setInt32(index * POLL_EVENTS_BYTES, fd, true)
      view.setInt16(index * POLL_EVENTS_BYTES + 4, POLLIN, true)
      view.setInt16(index * POLL_EVENTS_BYTES + 6, 0, true)
    })
    await attempt(() => shim.write_bytes(pointer, bytes))
    const ready = await invoke(shim, 'poll', pointer, fds.length, timeout_ms)
    await invoke(shim, 'free', pointer)
    return typeof ready === 'number' && ready > 0
  }
  return {
    kind: 'shim',
    shim,
    listen,
    accept,
    read,
    write,
    poll,
    close,
    close_listener,
    peer_uid: (handle) => (handle === null || handle === undefined ? null : handle.peer_uid),
    poll_events: { POLLIN, POLLOUT },
  }
}
const encode_fds = (fds) => {
  const bytes = new Uint8Array(fds.length * 4)
  const view = new DataView(bytes.buffer)
  fds.forEach((value, index) => view.setInt32(index * 4, value, true))
  return bytes
}
const decode_fds = (fd_bytes) => {
  const fds = []
  if (fd_bytes instanceof Error) return fds
  const view = new DataView(fd_bytes.buffer, fd_bytes.byteOffset, fd_bytes.byteLength)
  for (let index = 0; index < MAX_ANCILLARY_FDS; index += 1) {
    const fd = view.getInt32(index * 4, true)
    if (fd >= 0) fds.push(fd)
  }
  return fds
}
