// transport — direct TCP listener/connector over injected socket ops, DMSH
// framing through wire.js, bounded outbound queues and an in-memory pair for
// tests. Real sockets come from src/backend/mesh.js (libc via rt:ffi).

import { ENCODING_RAW, create_accumulator, encode_frame } from './wire.js'
import { format_host_port, validate_bind_host } from './bind.js'
import { create_emitter } from './events.js'
import { DEFAULT_MAX_QUEUE_BYTES } from './memory-pair.js'

export { create_memory_pair } from './memory-pair.js'

export const POLL_READ = 1
export const POLL_WRITE = 4
const POLL_ERRORS = 8 | 16 | 32
export const READ_BYTES = 65536
export const WAIT_MS = 2
export const DEFAULT_CONNECT_TIMEOUT_MS = 5000
export { DEFAULT_MAX_QUEUE_BYTES }

const TIMEOUT = Symbol('timeout')
const ENCODE_FIELDS = (message) => ({
  type: message?.type,
  flags: message?.flags ?? 0,
  sequence: message?.sequence ?? 0,
  metadata: message?.metadata,
  payload: message?.payload ?? new Uint8Array(0),
  encoding: message?.encoding ?? ENCODING_RAW,
})

const the_error = (error) => error
const the_noop = () => {}
const sleep_ms = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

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

const flush_writes = async (ops, fd, queue) => {
  while (queue.items.length > 0) {
    const written = await ops.send(fd, queue.items[0]).catch(the_error)
    if (written instanceof Error) return written
    if (written === null) return null
    if (!Number.isInteger(written) || written <= 0) return new Error('mesh transport: socket send made no progress')
    take_queue_head(queue, written)
  }
  return null
}

const read_available = async (ops, fd, accumulator, emit, read_bytes) => {
  for (let rounds = 0; rounds < 16; rounds++) {
    const chunk = await ops.recv(fd, read_bytes).catch(the_error)
    if (chunk instanceof Error) return chunk
    if (chunk === null) return null
    if (chunk.length === 0) return 'eof'
    const pushed = accumulator.push(chunk)
    if (!pushed.ok) return new Error(`mesh transport: malformed frame: ${pushed.errors.join('; ')}`)
    for (const frame of pushed.frames) emit('message', frame)
  }
  return null
}

const wait_activity = async (ops, fd, events, wait_ms) => {
  if (typeof ops.wait !== 'function') return sleep_ms(wait_ms)
  const revents = await ops.wait(fd, events, 0).catch(the_error)
  if (revents instanceof Error) return 0
  if (revents === 0) await sleep_ms(wait_ms)
  return revents
}

const create_connection = (options) => {
  const { ops, fd, remote = '', max_queue_bytes = DEFAULT_MAX_QUEUE_BYTES } = options
  const read_bytes = options.read_bytes ?? READ_BYTES
  const wait_ms = options.wait_ms ?? WAIT_MS
  const emitter = create_emitter()
  const accumulator = create_accumulator()
  const queue = { items: [], queued: 0 }
  let active = true
  let closing = false
  let socket_open = true
  let closed = false
  let started = false
  let resolve_done = null
  const loop_done = new Promise((resolve) => { resolve_done = resolve })

  const emit = (name, value) => emitter.emit(name, value)

  const shutdown = async (reason) => {
    active = false
    const first = !closed
    closed = true
    if (socket_open) {
      socket_open = false
      await ops.close(fd).catch(the_noop)
    }
    queue.items.length = 0
    queue.queued = 0
    if (first) emit('close', { reason })
  }

  const fail = async (error) => {
    emit('error', error)
    await shutdown('error')
  }

  const loop = async () => {
    while (active) {
      const flushed = await flush_writes(ops, fd, queue)
      if (flushed instanceof Error) return fail(flushed)
      if (!active) break
      const read = await read_available(ops, fd, accumulator, emit, read_bytes)
      if (read instanceof Error) return fail(read)
      if (read === 'eof') return shutdown('eof')
      if (closing && queue.items.length === 0) return shutdown('closed')
      const events = queue.items.length > 0 ? POLL_READ | POLL_WRITE : POLL_READ
      const revents = await wait_activity(ops, fd, events, wait_ms)
      if (typeof revents === 'number' && (revents & POLL_ERRORS) !== 0) {
        const read = await read_available(ops, fd, accumulator, emit, read_bytes)
        if (read instanceof Error) return fail(read)
        if (read === 'eof' || read === null) return shutdown('eof')
      }
    }
  }

  const send = (message) => {
    if (!active || closed) return new Error('mesh transport: connection is closed')
    const encoded = encode_frame(ENCODE_FIELDS(message))
    if (!encoded.ok) return new Error(`mesh transport: cannot encode frame: ${encoded.errors.join('; ')}`)
    return enqueue_frame(queue, encoded.bytes, max_queue_bytes)
  }

  const start = () => {
    if (started) return
    started = true
    loop()
      .catch((error) => fail(error instanceof Error ? error : new Error(String(error))))
      .finally(() => resolve_done?.())
  }

  const close = async (close_options = {}) => {
    if (closed) return
    const timeout_ms = Number.isInteger(close_options.timeout_ms) ? close_options.timeout_ms : 1000
    if (close_options.drain === false) {
      active = false
      if (started) await Promise.race([loop_done, sleep_ms(wait_ms * 4 + 50)])
      return shutdown(close_options.reason ?? 'closed')
    }
    closing = true
    if (started && queue.items.length > 0) await Promise.race([loop_done, sleep_ms(timeout_ms)])
    active = false
    if (started && !closed) await Promise.race([loop_done, sleep_ms(wait_ms * 4 + 50)])
    return shutdown(close_options.reason ?? 'closed')
  }

  return {
    fd,
    remote,
    max_queue_bytes,
    get closed() { return closed },
    get queued_bytes() { return queue.queued },
    send,
    start,
    close,
    on_message: (handler) => emitter.on('message', handler),
    on_close: (handler) => emitter.on('close', handler),
    on_error: (handler) => emitter.on('error', handler),
  }
}

const wait_listener = async (ops, fd, wait_ms) => {
  if (typeof ops.wait !== 'function') return sleep_ms(wait_ms)
  const revents = await ops.wait(fd, POLL_READ, 0).catch(the_error)
  if (revents instanceof Error) return 0
  if (revents === 0) await sleep_ms(wait_ms)
  return revents
}

const accept_loop = async (ops, listener) => {
  while (listener.active) {
    const accepted = await ops.accept(listener.fd).catch(the_error)
    if (accepted instanceof Error) {
      if (listener.active) listener.fail(accepted)
      return
    }
    if (accepted === null) {
      await wait_listener(ops, listener.fd, listener.wait_ms)
      continue
    }
    await accept_connection(ops, listener, accepted)
  }
}

const start_listener_loop = (ops, listener) => {
  const done = accept_loop(ops, listener).catch((error) => {
    listener.fail(error instanceof Error ? error : new Error(String(error)))
  })
  listener.loop_done = done
  return done
}

const close_listener = async (listener) => {
  if (listener.closed) return
  listener.closed = true
  listener.active = false
  await Promise.race([listener.loop_done, sleep_ms(listener.wait_ms * 4 + 50)])
  await Promise.all([...listener.connections].map((connection) => connection.close({ drain: false })))
  await listener.ops.close(listener.fd).catch(the_noop)
}

const accept_connection = async (ops, listener, fd) => {
  if (typeof ops.set_nodelay === 'function') await Promise.resolve(ops.set_nodelay(fd)).catch(the_noop)
  const remote = typeof ops.peer_addr === 'function' ? await Promise.resolve(ops.peer_addr(fd)).catch(() => '') : ''
  const connection = create_connection({
    ops,
    fd,
    remote: remote || 'unknown',
    max_queue_bytes: listener.max_queue_bytes,
    read_bytes: listener.read_bytes,
    wait_ms: listener.wait_ms,
  })
  listener.connections.add(connection)
  connection.on_close(() => listener.connections.delete(connection))
  connection.start()
  await Promise.resolve().then(() => listener.on_connection(connection)).catch((error) => listener.fail(error))
}

const listener_host = (options) => {
  const checked = validate_bind_host(options.host ?? '127.0.0.1')
  if (!checked.ok) return new Error(`mesh: ${checked.errors[0]}`)
  if (!checked.loopback && options.allow_non_loopback === false) return new Error(`mesh: listen host ${checked.host} is not loopback`)
  return checked
}

export const create_listener = async (options = {}) => {
  const ops = await load_socket_ops(options)
  if (ops instanceof Error) return ops
  const checked = listener_host(options)
  if (checked instanceof Error) return checked
  const port = options.port ?? 7444
  if (!Number.isInteger(port) || port < 0 || port > 65535) return new Error('mesh: invalid listen port')
  const bound = await Promise.resolve().then(() => ops.listen_tcp({ host: checked.host, port, backlog: options.backlog ?? 128 })).catch(the_error)
  if (bound instanceof Error) return bound
  if (!Number.isInteger(bound?.fd) || bound.fd < 0) return new Error('mesh: listener did not return a socket')
  return make_listener(ops, bound, { ...options, host: checked.host })
}

const make_listener = (ops, bound, options) => {
  const host = bound.host ?? options.host ?? '127.0.0.1'
  const listener = {
    ops,
    fd: bound.fd,
    host,
    port: bound.port,
    address: format_host_port(host, bound.port),
    active: true,
    closed: false,
    connections: new Set(),
    handlers: create_emitter(),
    on_connection: typeof options.on_connection === 'function' ? options.on_connection : the_noop,
    max_queue_bytes: options.max_queue_bytes ?? DEFAULT_MAX_QUEUE_BYTES,
    read_bytes: options.read_bytes ?? READ_BYTES,
    wait_ms: options.wait_ms ?? WAIT_MS,
  }
  listener.fail = (error) => listener.handlers.emit('error', error)
  listener.on_error = (handler) => listener.handlers.on('error', handler)
  listener.close = () => close_listener(listener)
  start_listener_loop(ops, listener)
  return listener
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
  const fd = await connect_with_timeout(ops, { host, port, timeout_ms })
  if (fd instanceof Error) return fd
  if (typeof ops.set_nodelay === 'function') await Promise.resolve(ops.set_nodelay(fd)).catch(the_noop)
  const remote = options.remote ?? (await peer_of(ops, fd, host, port))
  const connection = create_connection({
    ops,
    fd,
    remote,
    max_queue_bytes: options.max_queue_bytes ?? DEFAULT_MAX_QUEUE_BYTES,
    read_bytes: options.read_bytes ?? READ_BYTES,
    wait_ms: options.wait_ms ?? WAIT_MS,
  })
  connection.start()
  return connection
}

const connect_with_timeout = async (ops, { host, port, timeout_ms }) => {
  const attempt = Promise.resolve().then(() => ops.connect_tcp({ host, port, timeout_ms })).catch(the_error)
  let timer = null
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(TIMEOUT), timeout_ms)
  })
  const result = await Promise.race([attempt, timeout])
  clearTimeout(timer)
  if (result === TIMEOUT) {
    attempt.then((late) => {
      if (Number.isInteger(late) && late >= 0) ops.close(late).catch(the_noop)
    })
    return new Error(`mesh: connect to ${host}:${port} timed out after ${timeout_ms} ms`)
  }
  if (result instanceof Error) return result
  if (!Number.isInteger(result) || result < 0) return new Error(`mesh: connect to ${host}:${port} failed`)
  return result
}

const peer_of = async (ops, fd, host, port) => {
  if (typeof ops.peer_addr !== 'function') return `${host}:${port}`
  const remote = await Promise.resolve(ops.peer_addr(fd)).catch(() => '')
  return typeof remote === 'string' && remote !== '' ? remote : `${host}:${port}`
}




