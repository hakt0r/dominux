import { unix } from 'rt:net'
import { closeFd, remove, stat } from 'rt:io'
import { waitAny } from 'rt:os'
import { attempt, noop } from '../async.js'

const EMPTY = new Uint8Array(0), SEND_CHUNK = 65536, DEFAULT_MAX_FDS = 16, SEND_TIMEOUT_MS = 5
const FD_MODE_MASK = 0o170000, FD_MODE_SOCKET = 0o140000
const READ_EVENTS = 1 | 8 | 16 | 0x2000
const ERRNO_BY_CODE = Object.freeze({
  EPERM: 1,
  ENOENT: 2,
  EAGAIN: 11,
  EACCES: 13,
  EINVAL: 22,
  ENAMETOOLONG: 36,
  EADDRINUSE: 98,
  ECONNREFUSED: 111,
})
const is_ready_error = (error) =>
  error?.name === 'TimeoutError' || error?.name === 'TimedOut' || error?.code === 'ETIMEDOUT' ||
  error?.code === 'EAGAIN' || error?.code === 'WouldBlock'
const as_error = (error) => {
  if (!(error instanceof Error)) return new Error(String(error ?? 'dominux dbusd: failed'))
  if (!Number.isInteger(error.errno)) {
    const errno = ERRNO_BY_CODE[error.code]
    if (errno !== undefined) error.errno = errno
  }
  return error
}
const close_raw_fd = (fd) => {
  if (!Number.isInteger(fd) || fd < 0) return null
  try {
    const result = closeFd(fd)
    if (result && typeof result.catch === 'function') result.catch(noop)
  } catch (error) {
    noop()
  }
  return null
}
const bytes_of = (data) => {
  if (data === null || data === undefined) return EMPTY
  if (typeof data.retain === 'function') return data.retain()
  if (data instanceof Uint8Array) return data.slice()
  return new Uint8Array(data)
}
const connection_transport = (socket, max_fds) => {
  let closed = false
  let ready_events = 0
  return {
    fd: socket.fd,
    get closed() {
      return closed
    },
    set_ready: (events) => {
      ready_events = Number.isFinite(events) ? Number(events) : 0
    },
    poll: async () => {
      if (closed) return false
      ready_events = 0
      const ready = await attempt(() =>
        waitAny([{ fd: socket.fd, events: READ_EVENTS }], { timeout: 1 })
      )
      if (ready instanceof Error || !Array.isArray(ready) || ready.length === 0) return false
      ready_events = ready[0].events ?? 0
      return (ready_events & READ_EVENTS) !== 0
    },
    read: async () => {
      if (closed) return null
      const events = ready_events
      const message = await attempt(() => socket.recvmsg({ timeout: 0 }))
      if (message instanceof Error) {
        if (is_ready_error(message)) return EMPTY
        return as_error(message)
      }
      if (message !== null && message !== undefined) {
        const fds = Array.isArray(message.fds) ? message.fds : []
        const bytes = bytes_of(message.data)
        if (fds.length > max_fds) {
          for (const fd of fds) close_raw_fd(fd)
          return new Error('dominux dbusd: too many received descriptors')
        }
        return fds.length > 0 ? { bytes, fds } : bytes
      }
      if ((events & (8 | 16 | 0x2000)) !== 0) return null
      return EMPTY
    },
    write: async (bytes, fds = []) => {
      if (closed) return new Error('dominux dbusd: connection is closed')
      if (bytes.length === 0) return 0
      const chunk = bytes.length > SEND_CHUNK ? bytes.subarray(0, SEND_CHUNK) : bytes
      const result = await attempt(() => socket.sendmsg(chunk, fds, { timeout: SEND_TIMEOUT_MS }))
      if (result instanceof Error) {
        return is_ready_error(result) ? 0 : as_error(result)
      }
      return Number(result)
    },
    close_fd: (target) => close_raw_fd(target),
    peer_cred: async () => {
      if (closed) return new Error('dominux dbusd: connection is closed')
      const cred = await attempt(() => socket.peerCred())
      if (cred instanceof Error) {
        return new Error(`dominux dbusd: peer credentials unavailable: ${as_error(cred).message}`)
      }
      return cred
    },
    close: async () => {
      if (closed) return
      closed = true
      await attempt(() => socket.close())
    },
  }
}
const is_socket_info = (info) => (Number(info?.mode ?? 0) & FD_MODE_MASK) === FD_MODE_SOCKET
const error_code = (error) => (typeof error?.code === 'string' ? error.code : '')
const probe_existing_path = async (path) => {
  const info = await attempt(() => stat(path))
  if (info == null || info instanceof Error) return null
  if (!is_socket_info(info)) return new Error(`dominux dbusd: ${path} exists and is not a socket`)
  const probe = await attempt(() => unix.connect({ path }))
  if (!(probe instanceof Error)) {
    await attempt(() => probe.close())
    const error = new Error(`dominux dbusd: ${path} is owned by another process`)
    error.errno = ERRNO_BY_CODE.EADDRINUSE
    error.code = 'socket-live'
    return error
  }
  const code = error_code(probe)
  const errno = Number.isInteger(probe.errno) ? probe.errno : ERRNO_BY_CODE[code]
  const stale = code === 'ECONNREFUSED' || code === 'ENOENT' || errno === 111 || errno === 2
  if (!stale) return as_error(probe)
  await attempt(() => remove(path)).catch(noop)
  return null
}
export const open_bus_transport = async (options = {}) => {
  const inherited = Number.isInteger(options.fd) && options.fd >= 0
  let listener = null
  let owned_path = null
  if (inherited) {
    listener = await attempt(() => unix.listen({ fd: options.fd }, { backlog: options.backlog ?? 64 }))
    if (listener instanceof Error) return as_error(listener)
  } else {
    if (typeof options.path !== 'string' || options.path === '') {
      return new Error('dominux dbusd: a listener fd or unix socket path is required')
    }
    const occupied = await probe_existing_path(options.path)
    if (occupied instanceof Error) return occupied
    const made = await attempt(() =>
      unix.listen({ path: options.path }, { mode: options.mode ?? 0o600, backlog: options.backlog ?? 64 })
    )
    if (made instanceof Error) return as_error(made)
    listener = made
    owned_path = options.path
  }
  const max_fds = Number.isInteger(options.max_unix_fds) && options.max_unix_fds >= 0
    ? options.max_unix_fds
    : DEFAULT_MAX_FDS
  let closed = false
  return {
    fd: listener.fd,
    path: options.path ?? listener.path ?? null,
    get closed() {
      return closed
    },
    poll: async () => {
      if (closed) return false
      const ready = await attempt(() =>
        waitAny([{ fd: listener.fd, events: READ_EVENTS }], { timeout: 1 })
      )
      return Array.isArray(ready) && ready.length > 0
    },
    accept: async () => {
      if (closed) return new Error('dominux dbusd: listener is closed')
      const socket = await attempt(() => listener.accept({ timeout: 0 }))
      if (socket instanceof Error) return as_error(socket)
      if (socket === null || socket === undefined) return null
      const transport = connection_transport(socket, max_fds)
      return transport
    },
    close_fd: (target) => close_raw_fd(target),
    close: async () => {
      if (closed) return
      closed = true
      await attempt(() => listener.close())
      if (owned_path !== null) await attempt(() => remove(owned_path).catch(noop))
    },
  }
}
