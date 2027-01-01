import { attempt, noop } from '../async.js'
import { chmod, closeFd, mkdir, remove, stat } from 'rt:io'
import { unix } from 'rt:net'
import { waitAny } from 'rt:os'
import { split_segments } from './segments.js'
const DEFAULT_READ_CHUNK = 65536
const DEFAULT_BACKLOG = 64
const SEND_CHUNK = 65536
const SEND_TIMEOUT_MS = 5
const READ_EVENTS = 1 | 8 | 16 | 0x2000
const WRITE_EVENTS = 4 | 8 | 16 | 0x2000
const SOCKET_TYPE_MASK = 0o170000
const SOCKET_TYPE = 0o140000
const is_timeout = (error) =>
  error?.name === 'TimeoutError' || error?.name === 'TimedOut' || error?.code === 'ETIMEDOUT'
const is_ready_error = (error) =>
  is_timeout(error) || error?.code === 'EAGAIN' || error?.code === 'WouldBlock' || error?.code === 'Busy' ||
  error?.errno === 11
const denied = (error) =>
  error?.errno === 13 || error?.errno === 1 || error?.code === 'EACCES' || error?.code === 'EPERM'
const bytes_of = (data) => {
  if (data === null || data === undefined) return new Uint8Array(0)
  if (typeof data.retain === 'function') return data.retain()
  if (data instanceof Uint8Array) return data.slice()
  return new Uint8Array(data)
}
const load_optional_shim = async (explicit) => {
  if (explicit instanceof Error) return explicit
  if (explicit !== undefined) return explicit
  const module = await attempt(() => import('../backend/shim.js'))
  if (module instanceof Error) return null
  const loaded = await attempt(() => module.load_shim())
  return loaded instanceof Error ? null : loaded
}
const clear_path = async (path, label) => {
  const info = await attempt(() => stat(path))
  if (info === null || info === undefined || info instanceof Error) return null
  if ((Number(info.mode ?? 0) & SOCKET_TYPE_MASK) !== SOCKET_TYPE) {
    return new Error(`audio: ${label} path ${path} exists and is not a socket`)
  }
  const probe = await attempt(() => unix.connect({ path }))
  if (!(probe instanceof Error)) {
    await attempt(() => probe.close())
    return new Error(`audio: ${label} path ${path} is owned by another process`)
  }
  if (denied(probe)) return new Error(`audio: ${label} path ${path} is owned by another process`)
  await attempt(() => remove(path)).catch(noop)
  return null
}
export const create_shim_transport = async (options = {}) => {
  if (options.shim instanceof Error) return options.shim
  const shim = await load_optional_shim(options.shim)
  if (shim instanceof Error) return shim
  const listeners = new Map()
  const handles = new Map()
  let next_id = 1
  const listener_by_id = (id) => {
    for (const listener of listeners.values()) if (listener.id === id) return listener
    return null
  }
  const listen = async (name, listen_options = {}) => {
    const existing = listeners.get(name)
    if (existing !== undefined && !existing.closed) return existing.id
    const backlog = listen_options.backlog ?? DEFAULT_BACKLOG
    const mode = listen_options.mode ?? 0o600
    let handle = null
    let path = listen_options.path ?? null
    if (Number.isInteger(listen_options.fd) && listen_options.fd >= 0) {
      handle = await attempt(() => unix.listen({ fd: listen_options.fd }, { backlog }))
      if (handle instanceof Error) return handle
    } else {
      if (typeof path !== 'string' || path === '') {
        return new Error(`audio: listener ${name} has neither fd nor path`)
      }
      const cut = path.lastIndexOf('/')
      if (cut > 0) await attempt(() => mkdir(path.slice(0, cut)))
      const conflict = await clear_path(path, name)
      if (conflict instanceof Error) return conflict
      handle = await attempt(() => unix.listen({ path }, { mode, backlog }))
      if (handle instanceof Error) return handle
      await attempt(() => chmod(path, mode)).catch(noop)
    }
    const id = `${name}:${handle.id}`
    listeners.set(name, { id, name, handle, fd: handle.fd, path, owned: true, closed: false })
    return id
  }
  const accept = async (listener_id) => {
    const listener = listener_by_id(listener_id)
    if (listener === null || listener.closed) return null
    const socket = await attempt(() => listener.handle.accept({ timeout: 0 }))
    if (socket instanceof Error) return socket
    if (socket === null || socket === undefined) return null
    const cred = await attempt(() => socket.peerCred())
    const peer_uid = cred instanceof Error || !Number.isInteger(cred?.uid) ? null : cred.uid
    const handle = {
      kind: 'unix',
      fd: socket.fd,
      id: next_id++,
      peer_uid,
      socket,
      closed: false,
      want_write: false,
      ready: false,
      hangup: false,
      pending: null,
    }
    handles.set(handle.fd, handle)
    return handle
  }
  const read_pending = (handle, max) => {
    const pending = handle.pending
    if (pending === null || pending.length === 0) return null
    const take = Math.min(max, pending.length)
    const bytes = pending.subarray(0, take)
    handle.pending = take >= pending.length ? null : pending.subarray(take)
    return { bytes, fds: [] }
  }
  const read = async (handle, max) => {
    if (handle === null || handle === undefined || handle.closed) return { eof: true }
    const limit = Math.max(1, Math.min(max, DEFAULT_READ_CHUNK))
    const buffered = read_pending(handle, limit)
    if (buffered !== null) return buffered
    if (!handle.ready) return null
    handle.ready = false
    const message = await attempt(() => handle.socket.recvmsg({ timeout: 0 }))
    if (message instanceof Error) return is_timeout(message) ? null : message
    if (message !== null && message !== undefined) {
      const bytes = bytes_of(message.data)
      const fds = Array.isArray(message.fds) ? message.fds : []
      if (bytes.length > limit) {
        handle.pending = bytes.subarray(limit)
        return { bytes: bytes.subarray(0, limit), fds }
      }
      return { bytes, fds }
    }
    if (handle.hangup) return { eof: true }
    return null
  }
  const send_chunk = async (handle, bytes, fds) => {
    const sent = await attempt(() => handle.socket.sendmsg(bytes, fds, { timeout: SEND_TIMEOUT_MS }))
    if (sent instanceof Error) {
      if (is_ready_error(sent)) {
        handle.want_write = true
        return 0
      }
      return sent
    }
    const count = Number(sent)
    if (!Number.isFinite(count) || count <= 0) {
      handle.want_write = true
      return 0
    }
    handle.want_write = false
    return count
  }
  const send_segment = async (handle, bytes, fds) => {
    let offset = 0
    let pending_fds = fds
    while (offset < bytes.length) {
      const end = Math.min(bytes.length, offset + SEND_CHUNK)
      const wanted = end - offset
      const got = await send_chunk(handle, bytes.subarray(offset, end), pending_fds)
      if (got instanceof Error) return offset > 0 ? offset : got
      if (got <= 0) return offset > 0 ? offset : 0
      offset += got
      pending_fds = []
      if (got < wanted) return offset
    }
    return offset
  }
  const write = async (handle, bytes, ancillaries = []) => {
    if (handle === null || handle === undefined || handle.closed) return new Error('audio: connection closed')
    if (bytes.length === 0) return 0
    let total = 0
    for (const segment of split_segments(bytes, ancillaries)) {
      if (segment.bytes.length === 0) continue
      const got = await send_segment(handle, segment.bytes, segment.fds)
      if (got instanceof Error) return got
      total += got
      if (got < segment.bytes.length) return total
    }
    return total
  }
  const close = async (handle) => {
    if (handle === null || handle === undefined) return null
    if (handle.closed) return null
    handle.closed = true
    handles.delete(handle.fd)
    handle.pending = null
    await attempt(() => handle.socket.close())
    return null
  }
  const close_listener = async (listener_id) => {
    const listener = listener_by_id(listener_id)
    if (listener === null || listener.closed) return null
    listener.closed = true
    await attempt(() => listener.handle.close())
    return null
  }
  const close_fd = (fd) => {
    if (!Number.isInteger(fd) || fd < 0) return null
    try {
      const result = closeFd(fd)
      if (result && typeof result.catch === 'function') result.catch(noop)
    } catch (error) {
      noop()
    }
    return null
  }
  const poll_entries = () => {
    const entries = []
    for (const listener of listeners.values()) {
      if (listener.closed) continue
      entries.push({ fd: listener.fd, events: READ_EVENTS })
    }
    for (const handle of handles.values()) {
      if (handle.closed) continue
      entries.push({
        fd: handle.fd,
        events: READ_EVENTS | (handle.want_write ? WRITE_EVENTS : 0),
      })
    }
    return entries
  }
  const wait_for = async (entries, timeout_ms, signal) => {
    const settings = signal ? { signal } : {}
    if (Number.isFinite(timeout_ms) && timeout_ms >= 0) {
      settings.timeout = Math.max(0, Math.ceil(Number(timeout_ms) || 0))
    }
    if (entries.length === 0) {
      if (settings.timeout === undefined) {
        if (signal?.aborted === true) return false
        if (signal === undefined || signal === null) return false
        await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
        return false
      }
      const paused = await attempt(() => waitAny([], settings))
      return paused instanceof Error ? paused : false
    }
    const waited = await attempt(() => waitAny(entries, settings))
    if (waited instanceof Error) return waited
    if (waited.length === 0) return false
    for (const entry of waited) {
      const handle = handles.get(entry.fd)
      if (handle === undefined) continue
      handle.hangup = (entry.events & (8 | 16 | 0x2000)) !== 0
      if ((entry.events & READ_EVENTS) !== 0) handle.ready = true
    }
    return true
  }
  const poll = async (timeout_ms, signal = null) => {
    for (const handle of handles.values()) {
      handle.ready = false
      handle.hangup = false
    }
    return wait_for(poll_entries(), timeout_ms, signal)
  }
  return {
    kind: 'unix',
    shim,
    listen,
    accept,
    read,
    write,
    poll,
    close,
    close_listener,
    clear_events: () => {
      for (const handle of handles.values()) {
        handle.ready = false
        handle.hangup = false
      }
    },
    closeFd: close_fd,
    peer_uid: (handle) => (handle === null || handle === undefined ? null : handle.peer_uid),
    poll_events: { POLLIN: 1, POLLOUT: 4 },
  }
}
