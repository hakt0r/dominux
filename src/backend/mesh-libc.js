import { tcp, unix } from 'rt:net'
import { waitAny } from 'rt:os'
import { chmod, remove } from 'rt:io'
import { attempt, noop } from '../async.js'
export const LIBRARY = 'libc.so.6'
const READ_BYTES = 65536
const SYNTHETIC_FD = 1_000_000
const TIMEOUT = Symbol('mesh.timeout')
const own_bytes = (data) => {
  if (data === null || data === undefined) return new Uint8Array(0)
  if (typeof data.retain === 'function') return data.retain()
  return data instanceof Uint8Array ? data.slice() : new Uint8Array(data)
}
const with_timeout = async (promise, timeout_ms, label) => {
  if (!Number.isInteger(timeout_ms) || timeout_ms <= 0) return promise
  let timer = null
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(TIMEOUT), timeout_ms)
  })
  const result = await Promise.race([promise, timeout])
  if (timer !== null) clearTimeout(timer)
  if (result !== TIMEOUT) return result
  promise.then((late) => {
    if (late instanceof Error || late === null || late === undefined) return
    if (typeof late.close === 'function') attempt(() => late.close()).catch(noop)
  }, noop)
  return new Error(`mesh backend: ${label} timed out after ${timeout_ms} ms`)
}
const close_received_fds = (socket, fds) => {
  for (const fd of Array.isArray(fds) ? fds : []) {
    if (!Number.isInteger(fd) || fd < 0) continue
    if (typeof socket.closeFd === 'function') {
      attempt(() => socket.closeFd(fd)).catch(noop)
    }
  }
}
const mark_listener = (listener) => {
  if (listener === null || listener === undefined || typeof listener.accept !== 'function') return listener
  const accept = listener.accept.bind(listener)
  listener.accept = async (options) => {
    const socket = await accept(options)
    if (socket !== null && socket !== undefined && typeof socket === 'object') socket.needs_mux = true
    return socket
  }
  return listener
}
export const open_tcp_listener = async ({ host = '127.0.0.1', port = 7444, backlog = 128, reusePort = false } = {}) => {
  if (!Number.isInteger(port) || port < 0 || port > 65535) return new Error('mesh backend: invalid TCP port')
  const made = await attempt(() => tcp.listen({ host, port, backlog, reusePort: reusePort === true }))
  return made instanceof Error ? made : mark_listener(made)
}
export const open_tcp_socket = async ({ host, port, timeout_ms } = {}) => {
  if (typeof host !== 'string' || host === '') return new Error('mesh backend: connect host is required')
  if (!Number.isInteger(port) || port < 1 || port > 65535) return new Error('mesh backend: invalid TCP port')
  const options = { host, port, noDelay: true }
  if (Number.isInteger(timeout_ms) && timeout_ms > 0) options.timeout = timeout_ms
  const made = await attempt(() => tcp.connect(options))
  if (made instanceof Error) return made
  made.needs_mux = true
  made.remote = `${host}:${port}`
  return made
}
export const open_unix_listener = async ({ path, abstract, fd, mode = 0o600, backlog = 16 } = {}) => {
  if (Number.isInteger(fd) && fd >= 0) return mark_listener(await attempt(() => unix.listen({ fd }, { backlog })))
  const has_abstract = typeof abstract === 'string' && abstract !== ''
  if (!has_abstract && (typeof path !== 'string' || path === '')) {
    return new Error('mesh backend: invalid unix socket path')
  }
  const address = has_abstract ? { abstract } : { path }
  if (!has_abstract) await remove(path).catch(noop)
  const made = await attempt(() => unix.listen(address, { mode, backlog }))
  if (made instanceof Error) return made
  if (typeof path === 'string') await chmod(path, mode).catch(noop)
  return mark_listener(made)
}
export const open_unix_socket = async ({ path, abstract, timeout_ms } = {}) => {
  const has_abstract = typeof abstract === 'string' && abstract !== ''
  if (!has_abstract && (typeof path !== 'string' || path === '')) {
    return new Error('mesh backend: invalid unix socket path')
  }
  const address = has_abstract ? { abstract } : { path }
  const label = has_abstract ? `@${abstract}` : path
  const made = await with_timeout(attempt(() => unix.connect(address)), timeout_ms, `connect ${label}`)
  if (made instanceof Error) return made
  made.needs_mux = true
  made.remote = label
  return made
}
const with_registry = (adapter) => {
  const listeners = new Map()
  const sockets = new Map()
  let next_fd = SYNTHETIC_FD
  const id_of = (resource) => {
    if (Number.isInteger(resource?.fd) && resource.fd >= 0) return resource.fd
    return next_fd++
  }
  const store_listener = (resource) => {
    const id = id_of(resource)
    listeners.set(id, resource)
    return id
  }
  const store_socket = (resource) => {
    const id = id_of(resource)
    sockets.set(id, resource)
    return id
  }
  const find_socket = (fd) => sockets.get(fd)
  const close_id = async (fd) => {
    const listener = listeners.get(fd)
    if (listener !== undefined) {
      listeners.delete(fd)
      await attempt(() => listener.close()).catch(noop)
      return
    }
    const socket = sockets.get(fd)
    if (socket !== undefined) {
      sockets.delete(fd)
      await attempt(() => socket.close()).catch(noop)
    }
  }
  return {
    legacy_listen_tcp: async (options = {}) => {
      const made = await adapter.tcp_listen(options)
      if (made instanceof Error) return made
      return { ok: true, fd: store_listener(made), host: made.host ?? options.host, port: made.port }
    },
    legacy_listen_unix: async (options = {}) => {
      const made = await adapter.unix_listen(options)
      if (made instanceof Error) return made
      return { ok: true, fd: store_listener(made), path: made.path ?? options.path }
    },
    legacy_connect_tcp: async (options = {}) => {
      const made = await adapter.tcp_connect(options)
      if (made instanceof Error) return made
      return store_socket(made)
    },
    legacy_connect_unix: async (options = {}) => {
      const made = await adapter.unix_connect(options)
      if (made instanceof Error) return made
      return store_socket(made)
    },
    legacy_accept: async (fd) => {
      const listener = listeners.get(fd)
      if (listener === undefined) return new Error('mesh backend: unknown listener')
      const socket = await attempt(() => listener.accept({ timeout: 0 }))
      if (socket instanceof Error) return socket
      if (socket === null || socket === undefined) return null
      if (typeof socket.setNoDelay === 'function') await attempt(() => socket.setNoDelay(true)).catch(noop)
      return store_socket(socket)
    },
    legacy_recv: async (fd, max_bytes = READ_BYTES) => {
      const socket = find_socket(fd)
      if (socket === undefined) return new Error('mesh backend: unknown socket')
      const message = await attempt(() => socket.recvmsg({ timeout: 0 }))
      if (message instanceof Error) return message
      if (message === null || message === undefined) return null
      close_received_fds(socket, message.fds)
      const bytes = own_bytes(message.data)
      return bytes.length > max_bytes ? bytes.slice(0, max_bytes) : bytes
    },
    legacy_send: async (fd, bytes) => {
      const socket = find_socket(fd)
      if (socket === undefined) return new Error('mesh backend: unknown socket')
      const written = await attempt(() => socket.sendmsg(bytes, [], {}))
      return written instanceof Error ? written : written
    },
    legacy_wait: async (fd, events, timeout_ms, signal = null) => {
      const resource = sockets.get(fd) ?? listeners.get(fd)
      const raw = resource?.fd
      if (!Number.isInteger(raw) || raw < 0) return 0
      const settings = {}
      if (Number.isInteger(timeout_ms) && timeout_ms > 0) settings.timeout = timeout_ms
      if (signal !== null && signal !== undefined) settings.signal = signal
      const ready = await attempt(() => waitAny([{ fd: raw, events }], settings))
      if (ready instanceof Error || !Array.isArray(ready) || ready.length === 0) return 0
      return Number(ready[0].events) || 0
    },
    legacy_close: async (fd) => {
      await close_id(fd)
    },
    legacy_peer_addr: async (fd) => find_socket(fd)?.remote ?? '',
    legacy_set_nodelay: async (fd) => {
      const socket = find_socket(fd)
      if (socket !== undefined && typeof socket.setNoDelay === 'function') socket.setNoDelay(true)
      return null
    },
    legacy_set_nonblock: async () => null,
    adopt_listener: (fd) => {
      const listener = listeners.get(fd)
      if (listener === undefined) return null
      listeners.delete(fd)
      return listener
    },
  }
}
const create_adapter = () => {
  const stream_adapter = {
    tcp_listen: (options) => open_tcp_listener(options),
    tcp_connect: (options) => open_tcp_socket(options),
    unix_listen: (options) => open_unix_listener(options),
    unix_connect: (options) => open_unix_socket(options),
  }
  const registry = with_registry(stream_adapter)
  return {
    tcp_listen: (options) => stream_adapter.tcp_listen(options),
    tcp_connect: (options) => stream_adapter.tcp_connect(options),
    unix_listen: (options) => stream_adapter.unix_listen(options),
    unix_connect: (options) => stream_adapter.unix_connect(options),
    listen_tcp: (options) => registry.legacy_listen_tcp(options),
    listen_unix: (options) => registry.legacy_listen_unix(options),
    connect_tcp: (options) => registry.legacy_connect_tcp(options),
    connect_unix: (options) => registry.legacy_connect_unix(options),
    accept: (fd) => registry.legacy_accept(fd),
    recv: (fd, max_bytes) => registry.legacy_recv(fd, max_bytes),
    send: (fd, bytes) => registry.legacy_send(fd, bytes),
    wait: (fd, events, timeout_ms, signal) => registry.legacy_wait(fd, events, timeout_ms, signal),
    close: (fd) => registry.legacy_close(fd),
    peer_addr: (fd) => registry.legacy_peer_addr(fd),
    set_nodelay: (fd) => registry.legacy_set_nodelay(fd),
    set_nonblock: (fd) => registry.legacy_set_nonblock(fd),
    adopt_listener: (fd) => registry.adopt_listener(fd),
  }
}
export const open_libc = async () => ({ lib: null, calls: null })
export const build_adapter = (_lib, _calls) => create_adapter()
