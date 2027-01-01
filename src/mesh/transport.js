import { FD, waitAny } from 'rt:os'
import { as_empty, as_error, attempt, noop, the_error } from '../async.js'
import { create_accumulator, encode_frame, ENCODING_RAW } from './wire.js'
import { format_host_port, validate_bind_host } from './bind.js'
import { create_emitter } from './events.js'
import { DEFAULT_MAX_QUEUE_BYTES } from './memory-pair.js'
export { create_memory_pair } from './memory-pair.js'
export const POLL_READ = 1
export const POLL_WRITE = 4
export const READ_BYTES = 65536
export const DEFAULT_CONNECT_TIMEOUT_MS = 5000
export { DEFAULT_MAX_QUEUE_BYTES }
const TIMEOUT = Symbol('mesh.timeout')
const ENCODE_FIELDS = (message) => ({
  type: message?.type,
  flags: message?.flags ?? 0,
  sequence: message?.sequence ?? 0,
  metadata: message?.metadata,
  payload: message?.payload ?? new Uint8Array(0),
  encoding: message?.encoding ?? ENCODING_RAW,
})
const timeout_error = (ms) =>
  Object.assign(new Error(`mesh transport: operation timed out after ${ms} ms`), {
    name: 'TimeoutError',
    code: 'ETIMEDOUT',
  })
const abort_error = (signal) => {
  if (signal?.reason instanceof Error) return signal.reason
  return Object.assign(new Error('mesh transport: operation aborted'), { name: 'AbortError', code: 'ABORT_ERR' })
}
const is_abort = (error) => error?.name === 'AbortError' || error?.code === 'ABORT_ERR'
export const own_bytes = (data) => {
  if (data === null || data === undefined) return new Uint8Array(0)
  if (typeof data.retain === 'function') return data.retain()
  return data instanceof Uint8Array ? data.slice() : new Uint8Array(data)
}
const to_bytes = (data) => {
  if (data instanceof Uint8Array) return data
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  if (typeof data === 'string') return new TextEncoder().encode(data)
  return new Uint8Array(0)
}
const legacy_wait = async (ops, fd, events, timeout_ms, signal) => {
  if (typeof ops?.wait !== 'function') return 0
  const revents = await attempt(() => ops.wait(fd, events, timeout_ms, signal))
  return revents instanceof Error ? 0 : Number(revents) || 0
}
const wait_left = (deadline) => {
  if (deadline === null) return undefined
  const left = deadline - Date.now()
  return Math.max(1, Math.ceil(left))
}
const legacy_socket = (ops, fd, remote) => {
  let closed = false
  const socket = {
    fd,
    needs_mux: false,
    remote,
    get closed() {
      return closed
    },
    async sendmsg(data, fds = [], settings = {}) {
      const bytes = to_bytes(data)
      if (bytes.length === 0) return 0
      const deadline = Number.isFinite(settings?.timeout) ? Date.now() + Math.max(0, settings.timeout) : null
      let offset = 0
      while (offset < bytes.length) {
        if (settings?.signal?.aborted) throw abort_error(settings.signal)
        const written = await attempt(() => ops.send(fd, bytes.subarray(offset)))
        if (written instanceof Error) throw written
        if (written === null || written === undefined) {
          if (deadline !== null && Date.now() >= deadline) throw timeout_error(settings.timeout)
          await legacy_wait(ops, fd, POLL_WRITE, wait_left(deadline), settings.signal)
          continue
        }
        const count = Number(written)
        if (!Number.isFinite(count) || count <= 0) throw new Error('mesh transport: socket send made no progress')
        offset += Math.min(count, bytes.length - offset)
      }
      return offset
    },
    async recvmsg(settings = {}) {
      if (closed) return null
      const deadline = Number.isFinite(settings?.timeout) ? Date.now() + Math.max(0, settings.timeout) : null
      for (;;) {
        if (settings?.signal?.aborted) throw abort_error(settings.signal)
        const chunk = await attempt(() => ops.recv(fd, READ_BYTES))
        if (chunk instanceof Error) throw chunk
        if (chunk === null || chunk === undefined) {
          if (deadline !== null && Date.now() >= deadline) throw timeout_error(settings.timeout)
          await legacy_wait(ops, fd, POLL_READ, wait_left(deadline), settings.signal)
          continue
        }
        const record = chunk instanceof Uint8Array ? { data: chunk, fds: [] } : chunk
        const bytes = to_bytes(record?.data ?? record)
        if (bytes.length === 0) return null
        return { data: bytes, fds: Array.isArray(record?.fds) ? record.fds : [] }
      }
    },
    async close() {
      if (closed) return
      closed = true
      await attempt(() => ops.close(fd)).catch(noop)
    },
    setNoDelay() {
      return socket
    },
  }
  return socket
}
const legacy_listener = (ops, bound, options) => {
  const fd = bound.fd
  let closed = false
  return {
    fd,
    host: bound.host ?? options.host,
    port: bound.port,
    path: bound.path,
    async accept(settings = {}) {
      for (;;) {
        if (closed) return null
        if (settings?.signal?.aborted) throw abort_error(settings.signal)
        const accepted = await attempt(() => ops.accept(fd))
        if (accepted instanceof Error) throw accepted
        if (accepted !== null && accepted !== undefined) {
          if (typeof accepted === 'object' && typeof accepted.recvmsg === 'function') return accepted
          const client_fd = Number(accepted)
          if (!Number.isInteger(client_fd) || client_fd < 0) throw new Error('mesh: listener did not return a socket')
          if (typeof ops.set_nodelay === 'function') await attempt(() => ops.set_nodelay(client_fd)).catch(noop)
          const remote = typeof ops.peer_addr === 'function' ? await attempt(() => ops.peer_addr(client_fd)) : ''
          return legacy_socket(ops, client_fd, remote instanceof Error ? '' : remote)
        }
        await legacy_wait(ops, fd, POLL_READ, undefined, settings.signal)
      }
    },
    async close() {
      if (closed) return
      closed = true
      await attempt(() => ops.close(fd)).catch(noop)
    },
  }
}
const listen_via = async (runner, ops, options) => {
  const bound = await attempt(() => runner(options))
  if (bound instanceof Error) return bound
  if (bound === null || bound === undefined) return new Error('mesh: listener failed')
  if (typeof bound.accept === 'function' && typeof bound.close === 'function') return bound
  if (typeof bound === 'number') return legacy_listener(ops, { fd: bound }, options)
  return legacy_listener(ops, bound, options)
}
const connect_via = async (runner, ops, options) => {
  const made = await attempt(() => runner(options))
  if (made instanceof Error) return made
  if (made && typeof made.sendmsg === 'function' && typeof made.recvmsg === 'function') return made
  if (!Number.isInteger(made) || made < 0) return new Error('mesh: connect failed')
  if (typeof ops.set_nodelay === 'function') await attempt(() => ops.set_nodelay(made)).catch(noop)
  const remote = typeof ops.peer_addr === 'function' ? await attempt(() => ops.peer_addr(made)) : ''
  return legacy_socket(ops, made, remote instanceof Error ? '' : remote)
}
const legacy_stream_ops = (ops) => ({
  listen_tcp: (options) => listen_via(ops.listen_tcp, ops, options),
  listen_unix: (options) => listen_via(ops.listen_unix, ops, options),
  connect_tcp: (options) => connect_via(ops.connect_tcp, ops, options),
  connect_unix: (options) => connect_via(ops.connect_unix, ops, options),
  adopt_listener: (fd) => (typeof ops.adopt_listener === 'function' ? ops.adopt_listener(fd) : null),
})
export const stream_ops_for = (ops) => {
  if (ops === null || typeof ops !== 'object') return ops
  if (
    typeof ops.tcp_listen === 'function' || typeof ops.tcp_connect === 'function' ||
    typeof ops.unix_listen === 'function' || typeof ops.unix_connect === 'function'
  ) return ops
  return legacy_stream_ops(ops)
}
export const load_socket_ops = async (options = {}) => {
  if (options.ops !== undefined && options.ops !== null) return options.ops
  const module = await import('../backend/mesh.js').catch(the_error)
  if (module instanceof Error) return module
  return module.load_backend().catch(the_error)
}
const enqueue_frame = (queue, bytes, max_queue_bytes) => {
  if (queue.queued + bytes.length > max_queue_bytes) {
    return new Error(`mesh transport: outbound queue exceeds ${max_queue_bytes} bytes`)
  }
  queue.items.push(bytes)
  queue.queued += bytes.length
  return null
}
const take_queue_head = (queue, written) => {
  const head = queue.items[0]
  const used = Math.min(written, head.length)
  queue.queued -= used
  if (used === head.length) queue.items.shift()
  else queue.items[0] = head.subarray(used)
  return used
}
const close_received_fds = (socket, fds) => {
  for (const fd of Array.isArray(fds) ? fds : []) {
    if (!Number.isInteger(fd) || fd < 0) continue
    if (typeof socket.closeFd === 'function') attempt(() => socket.closeFd(fd)).catch(noop)
  }
}
const STREAM_READ_EVENTS = FD.READABLE | FD.ERROR | FD.HANGUP | FD.INVALID | FD.PEER_HANGUP
const STREAM_EOF_EVENTS = FD.ERROR | FD.HANGUP | FD.INVALID | FD.PEER_HANGUP
const is_timeout_error = (error) =>
  error?.name === 'TimeoutError' || error?.name === 'TimedOut' || error?.code === 'ETIMEDOUT'
const create_stream_mux = (socket) => {
  let disposed = false
  let chain = Promise.resolve()
  const closed_abort = new AbortController()
  const serialize = (work) => {
    const result = chain.then(work, work)
    chain = result.then(() => undefined, () => undefined)
    return result
  }
  let active_watch = null
  const recv_try = () => serialize(() => socket.recvmsg({ timeout: 0 }))
  const watch_ready = (fd, signal, deadline) => {
    const controller = new AbortController()
    const abort = () => controller.abort()
    if (disposed || signal?.aborted || closed_abort.signal.aborted) controller.abort()
    signal?.addEventListener('abort', abort, { once: true })
    closed_abort.signal.addEventListener('abort', abort, { once: true })
    const options = { signal: controller.signal }
    if (deadline !== null) options.timeout = Math.max(0, Math.ceil(deadline - Date.now()))
    const ready = waitAny([{ fd, events: STREAM_READ_EVENTS }], options).catch(the_error).finally(() => {
      signal?.removeEventListener('abort', abort)
      closed_abort.signal.removeEventListener('abort', abort)
    })
    const watcher = { ready, cancel: abort }
    active_watch = watcher
    ready.then(() => {
      if (active_watch === watcher) active_watch = null
    })
    return watcher
  }
  const recv_error = (error, signal, timeout) => {
    if (signal?.aborted) return abort_error(signal)
    if (is_timeout_error(error)) return timeout_error(timeout)
    return error
  }
  const recvmsg = async (settings = {}) => {
    const signal = settings.signal ?? null
    const timeout = settings.timeout
    const deadline = Number.isFinite(timeout) ? Date.now() + Math.max(0, timeout) : null
    for (;;) {
      if (disposed) return null
      if (signal?.aborted) throw abort_error(signal)
      if (deadline !== null && Date.now() >= deadline) throw timeout_error(timeout)
      if (!Number.isInteger(socket.fd) || socket.fd < 0) {
        throw new Error('mesh transport: stream socket exposes no fd')
      }
      const watcher = watch_ready(socket.fd, signal, deadline)
      const outcome = await recv_try().catch(the_error)
      if (disposed) {
        watcher.cancel()
        return null
      }
      if (outcome instanceof Error) {
        watcher.cancel()
        throw recv_error(outcome, signal, timeout)
      }
      if (outcome !== null && outcome !== undefined) {
        watcher.cancel()
        return outcome
      }
      const ready = await watcher.ready
      if (disposed) return null
      if (ready instanceof Error) throw recv_error(ready, signal, timeout)
      if (ready.length === 0) {
        if (deadline !== null) throw timeout_error(timeout)
        continue
      }
      if ((Number(ready[0]?.events) || 0) & STREAM_EOF_EVENTS) {
        const last = await recv_try().catch(the_error)
        if (disposed) return null
        if (last instanceof Error) throw recv_error(last, signal, timeout)
        return last === null || last === undefined ? null : last
      }
    }
  }
  const sendmsg = async (data, fds = [], settings = {}) => {
    if (disposed) throw new Error('mesh transport: stream is closed')
    return serialize(() => socket.sendmsg(data, fds, settings))
  }
  const close_stream = async () => {
    if (disposed) return
    disposed = true
    closed_abort.abort()
    const watcher = active_watch
    if (watcher !== null) {
      watcher.cancel()
      await watcher.ready
    }
    await chain
    const drain = await attempt(() => socket.recvmsg({ timeout: 0 }))
    if (!(drain instanceof Error) && drain !== null && drain !== undefined && typeof drain === 'object') {
      close_received_fds(socket, drain.fds)
      if (typeof drain.data?.release === 'function') attempt(() => drain.data.release()).catch(noop)
    }
    await attempt(() => socket.close()).catch(noop)
  }
  return {
    fd: socket.fd,
    needs_mux: false,
    remote: socket.remote,
    sendmsg,
    recvmsg,
    close: close_stream,
    setNoDelay: typeof socket.setNoDelay === 'function' ? () => socket.setNoDelay(true) : undefined,
    closeFd: typeof socket.closeFd === 'function' ? (fd) => socket.closeFd(fd) : undefined,
    peerCred: typeof socket.peerCred === 'function' ? () => socket.peerCred() : undefined,
  }
}
const create_connection = (options) => {
  const stream = options.socket?.needs_mux === true ? create_stream_mux(options.socket) : options.socket
  const socket = stream
  const remote = options.remote ?? ''
  const max_queue_bytes = options.max_queue_bytes ?? DEFAULT_MAX_QUEUE_BYTES
  const emitter = create_emitter()
  const accumulator = create_accumulator()
  const queue = { items: [], queued: 0, wake: null }
  const drain_waiters = new Set()
  const read_abort = new AbortController()
  const write_abort = new AbortController()
  let active = true
  let closing = false
  let socket_open = true
  let closed = false
  let started = false
  let resolve_done = null
  const loop_done = new Promise((resolve) => {
    resolve_done = resolve
  })
  const emit = (name, value) => emitter.emit(name, value)
  const wake_writer = () => {
    const resolve = queue.wake
    queue.wake = null
    if (resolve !== null) resolve()
  }
  const settle_drain = (value) => {
    for (const finish of [...drain_waiters]) finish(value)
  }
  const shutdown = async (reason) => {
    if (closed) return
    closed = true
    active = false
    closing = true
    read_abort.abort()
    write_abort.abort()
    queue.items.length = 0
    queue.queued = 0
    wake_writer()
    settle_drain(false)
    if (socket_open) {
      socket_open = false
      await attempt(() => socket.close()).catch(noop)
    }
    emit('close', { reason })
  }
  const connection_fail = async (error) => {
    emit('error', as_error(error))
    await shutdown('error')
  }
  const read_loop = async () => {
    while (active && !closed) {
      const message = await attempt(() => socket.recvmsg({ signal: read_abort.signal }))
      if (!active || closed) return
      if (message instanceof Error) {
        if (is_abort(message)) return
        return connection_fail(message)
      }
      if (message === null || message === undefined) return shutdown('eof')
      close_received_fds(socket, message.fds)
      const bytes = own_bytes(message.data)
      if (bytes.length === 0) continue
      const pushed = accumulator.push(bytes)
      if (!pushed.ok) {
        return connection_fail(new Error(`mesh transport: malformed frame: ${pushed.errors.join('; ')}`))
      }
      for (const frame of pushed.frames) emit('message', frame)
    }
  }
  const write_loop = async () => {
    while (active) {
      while (queue.items.length > 0 && active) {
        const head = queue.items[0]
        const written = await attempt(() => socket.sendmsg(head, [], { signal: write_abort.signal }))
        if (written instanceof Error) {
          if (!active || is_abort(written)) return
          return connection_fail(written)
        }
        if (!Number.isInteger(written) || written <= 0) {
          return connection_fail(new Error('mesh transport: socket send made no progress'))
        }
        take_queue_head(queue, written)
      }
      if (queue.items.length === 0) settle_drain(true)
      if (closing && queue.items.length === 0) return shutdown('closed')
      if (!active) return
      await new Promise((resolve) => {
        queue.wake = resolve
      })
    }
  }
  const send = (message) => {
    if (!active || closed) return new Error('mesh transport: connection is closed')
    const encoded = encode_frame(ENCODE_FIELDS(message))
    if (!encoded.ok) return new Error(`mesh transport: cannot encode frame: ${encoded.errors.join('; ')}`)
    const error = enqueue_frame(queue, encoded.bytes, max_queue_bytes)
    if (error instanceof Error) return error
    wake_writer()
    return null
  }
  const start = () => {
    if (started) return
    started = true
    Promise.all([read_loop(), write_loop()]).catch(connection_fail).finally(() => resolve_done?.())
  }
  const wait_drain = (timeout_ms) => {
    if (queue.items.length === 0) return Promise.resolve(true)
    return new Promise((resolve) => {
      let timer = null
      const finish = (value) => {
        if (timer !== null) clearTimeout(timer)
        drain_waiters.delete(finish)
        resolve(value)
      }
      drain_waiters.add(finish)
      timer = setTimeout(() => finish(false), Math.max(0, timeout_ms))
    })
  }
  const close = async (close_options = {}) => {
    if (closed) return
    const timeout_ms = Number.isInteger(close_options.timeout_ms) ? close_options.timeout_ms : 1000
    if (close_options.drain === false) {
      await shutdown(close_options.reason ?? 'closed')
      if (started) await loop_done
      return
    }
    closing = true
    wake_writer()
    if (started && queue.items.length > 0) await wait_drain(timeout_ms)
    await shutdown(close_options.reason ?? 'closed')
    if (started) await loop_done
  }
  return {
    fd: socket.fd,
    remote,
    max_queue_bytes,
    get closed() {
      return closed
    },
    get queued_bytes() {
      return queue.queued
    },
    send,
    start,
    close,
    on_message: (handler) => emitter.on('message', handler),
    on_close: (handler) => emitter.on('close', handler),
    on_error: (handler) => emitter.on('error', handler),
  }
}
const accept_connection = async (listener, socket) => {
  if (typeof socket.setNoDelay === 'function') await attempt(() => socket.setNoDelay(true)).catch(noop)
  const remote = typeof socket.remote === 'string' && socket.remote !== ''
    ? socket.remote
    : typeof socket.peer_addr === 'function'
    ? await attempt(() => socket.peer_addr()).catch(as_empty)
    : ''
  const connection = create_connection({
    socket,
    remote: remote || 'unknown',
    max_queue_bytes: listener.max_queue_bytes,
    read_bytes: listener.read_bytes,
  })
  listener.connections.add(connection)
  connection.on_close(() => listener.connections.delete(connection))
  connection.start()
  await Promise.resolve().then(() => listener.on_connection(connection)).catch(listener.fail)
}
const accept_loop = async (listener) => {
  while (listener.active) {
    const accepted = await attempt(() => listener.listener.accept({ signal: listener.abort.signal }))
    if (accepted instanceof Error) {
      if (listener.active && !is_abort(accepted)) listener.fail(accepted)
      return
    }
    if (!listener.active) return
    if (accepted === null || accepted === undefined) continue
    await accept_connection(listener, accepted)
  }
}
const start_listener_loop = (listener) => {
  const on_error = (error) => listener.fail(as_error(error))
  const done = accept_loop(listener).catch(on_error)
  listener.loop_done = done
  return done
}
const close_listener = async (listener) => {
  if (listener.closed) return
  listener.closed = true
  listener.active = false
  listener.abort.abort()
  if (listener.loop_done !== null) await listener.loop_done
  await attempt(() => listener.listener.close()).catch(noop)
  await Promise.all([...listener.connections].map((connection) => connection.close({ drain: false })))
}
const listener_host = (options) => {
  const checked = validate_bind_host(options.host ?? '127.0.0.1')
  if (!checked.ok) return new Error(`mesh: ${checked.errors[0]}`)
  if (!checked.loopback && options.allow_non_loopback === false) {
    return new Error(`mesh: listen host ${checked.host} is not loopback`)
  }
  return checked
}
const make_listener = (stream_ops, bound, options) => {
  const host = bound.host ?? options.host ?? '127.0.0.1'
  const listener = {
    ops: stream_ops,
    fd: bound.fd ?? -1,
    host,
    port: bound.port,
    address: format_host_port(host, bound.port),
    active: true,
    closed: false,
    connections: new Set(),
    handlers: create_emitter(),
    on_connection: typeof options.on_connection === 'function' ? options.on_connection : noop,
    max_queue_bytes: options.max_queue_bytes ?? DEFAULT_MAX_QUEUE_BYTES,
    read_bytes: options.read_bytes ?? READ_BYTES,
    listener: bound,
    abort: new AbortController(),
    loop_done: null,
  }
  listener.fail = (error) => listener.handlers.emit('error', error)
  listener.on_error = (handler) => listener.handlers.on('error', handler)
  listener.close = () => close_listener(listener)
  start_listener_loop(listener)
  return listener
}
export const create_listener = async (options = {}) => {
  const ops = await load_socket_ops(options)
  if (ops instanceof Error) return ops
  const checked = listener_host(options)
  if (checked instanceof Error) return checked
  const port = options.port ?? 7444
  if (!Number.isInteger(port) || port < 0 || port > 65535) return new Error('mesh: invalid listen port')
  const stream_ops = stream_ops_for(ops)
  if (stream_ops === null || typeof stream_ops !== 'object') return new Error('mesh: socket ops are required')
  const listen_tcp = typeof stream_ops.tcp_listen === 'function'
    ? (listen_options) => stream_ops.tcp_listen(listen_options)
    : (listen_options) => stream_ops.listen_tcp(listen_options)
  const bound = await listen_via(
    () => listen_tcp({ host: checked.host, port, backlog: options.backlog ?? 128 }),
    stream_ops,
    { host: checked.host, port, backlog: options.backlog ?? 128 },
  )
  if (bound instanceof Error) return bound
  if (typeof bound.accept !== 'function') return new Error('mesh: listener did not return a socket')
  return make_listener(stream_ops, bound, { ...options, host: checked.host })
}
const connect_with_timeout = async (stream_ops, { host, port, timeout_ms }) => {
  const connect_tcp = typeof stream_ops.tcp_connect === 'function'
    ? (options) => stream_ops.tcp_connect(options)
    : (options) => stream_ops.connect_tcp(options)
  const pending = attempt(() => connect_tcp({ host, port, timeout_ms }))
  let timer = null
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(TIMEOUT), timeout_ms)
  })
  const result = await Promise.race([pending, timeout])
  if (timer !== null) clearTimeout(timer)
  if (result !== TIMEOUT) return result
  pending.then((late) => {
    if (late instanceof Error || late === null || late === undefined) return
    if (typeof late.close === 'function') attempt(() => late.close()).catch(noop)
  }, noop)
  return new Error(`mesh: connect to ${host}:${port} timed out after ${timeout_ms} ms`)
}
const peer_of = async (socket, host, port) => {
  if (typeof socket?.peer_addr === 'function') {
    const remote = await attempt(() => socket.peer_addr()).catch(as_empty)
    if (typeof remote === 'string' && remote !== '') return remote
  }
  return `${host}:${port}`
}
export const connect_to = async (options = {}) => {
  const ops = await load_socket_ops(options)
  if (ops instanceof Error) return ops
  const host = options.host
  const port = options.port
  if (typeof host !== 'string' || host === '') return new Error('mesh: connect host is required')
  if (!Number.isInteger(port) || port < 1 || port > 65535) return new Error('mesh: invalid connect port')
  const timeout_ms = Number.isInteger(options.timeout_ms) && options.timeout_ms >= 0
    ? options.timeout_ms
    : DEFAULT_CONNECT_TIMEOUT_MS
  const stream_ops = stream_ops_for(ops)
  if (stream_ops === null || typeof stream_ops !== 'object') return new Error('mesh: socket ops are required')
  const socket = await connect_with_timeout(stream_ops, { host, port, timeout_ms })
  if (socket instanceof Error) return socket
  if (
    socket === null || socket === undefined ||
    typeof socket.sendmsg !== 'function' || typeof socket.recvmsg !== 'function'
  ) {
    if (typeof socket?.close === 'function') attempt(() => socket.close()).catch(noop)
    return new Error(`mesh: connect to ${host}:${port} failed`)
  }
  if (typeof socket.setNoDelay === 'function') await attempt(() => socket.setNoDelay(true)).catch(noop)
  const remote = options.remote ?? (typeof socket.remote === 'string' && socket.remote !== ''
    ? socket.remote
    : await peer_of(socket, host, port))
  const connection = create_connection({
    socket,
    remote,
    max_queue_bytes: options.max_queue_bytes ?? DEFAULT_MAX_QUEUE_BYTES,
    read_bytes: options.read_bytes ?? READ_BYTES,
  })
  connection.start()
  return connection
}
