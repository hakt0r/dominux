import { remove } from 'rt:io'
import { create_listener_at } from './activation.js'
import * as sock from '../backend/sock.js'
import { attempt, noop, the_error } from '../async.js'
export const MAX_LINE = 64 * 1024
const CONTROL_MODE = 0o600
export const CONTROL_OPS = Object.freeze(['list', 'status', 'start', 'stop', 'restart', 'reload', 'log'])
const NAMED_OPS = new Set(['status', 'start', 'stop', 'restart', 'log'])
const DEFAULT_LOG_LINES = 20
const decoder = new TextDecoder(), encoder = new TextEncoder()
const real_timer = Object.freeze({
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (id) => clearTimeout(id),
})
const is_plain = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
export const error_code_of = (error) => (typeof error?.code === 'string' ? error.code : 'failed')
export const ok_response = (id, result) => ({ id: id ?? null, ok: true, result: result ?? null })
export const error_response = (id, code, message) => ({
  id: id ?? null,
  ok: false,
  error: { code, message: String(message ?? code) },
})
const parse_json = (line) => {
  try {
    return JSON.parse(line)
  } catch (error) {
    return error
  }
}
export const validate_request = (raw) => {
  const bad = (id, code, message) => ({ ok: false, id, code, message })
  if (!is_plain(raw)) return bad(null, 'invalid-request', 'request must be a JSON object')
  const id = Number.isInteger(raw.id) ? raw.id : null
  if (id === null) return bad(null, 'invalid-request', 'request id must be an integer')
  if (typeof raw.op !== 'string' || !CONTROL_OPS.includes(raw.op)) {
    return bad(id, 'unknown-op', `unknown control op ${String(raw.op)}`)
  }
  if (NAMED_OPS.has(raw.op) && (typeof raw.name !== 'string' || raw.name === '')) {
    return bad(id, 'invalid-request', `op ${raw.op} requires a service name`)
  }
  if (raw.scope !== undefined && raw.scope !== 'user' && raw.scope !== 'system') {
    return bad(id, 'invalid-request', 'scope must be user or system')
  }
  if (raw.lines !== undefined && (!Number.isInteger(raw.lines) || raw.lines <= 0 || raw.lines > 10000)) {
    return bad(id, 'invalid-request', 'lines must be a positive integer')
  }
  return {
    ok: true,
    request: { id, op: raw.op, name: raw.name, scope: raw.scope, lines: raw.lines ?? DEFAULT_LOG_LINES },
  }
}
export const dispatch_request = async (raw, control, options = {}) => {
  const checked = validate_request(raw)
  if (checked.ok !== true) return error_response(checked.id, checked.code, checked.message)
  const { id, op, name, lines } = checked.request
  const method = typeof control?.[op] === 'function' ? control[op].bind(control) : null
  if (method === null) return error_response(id, 'not-managable', `op ${op} is not available`)
  const args = op === 'list' || op === 'reload' ? [] : op === 'log' ? [name, { lines }] : [name],
    value = await attempt(() => method(...args))
  if (value instanceof Error) return error_response(id, error_code_of(value), value.message)
  if (op === 'status' && (value === null || value === undefined)) {
    return error_response(id, 'unknown-unit', `unknown service unit ${name}`)
  }
  return ok_response(id, value)
}
const uid_allowed = (uid, allowed, scope) => uid === allowed || (scope === 'system' && uid === 0)
export const create_control_server = async (options = {}) => {
  const handler = options.control ?? options.handler ?? options.handlers ?? options.ops ?? {}, path = options.path
  if (typeof path !== 'string' || path === '') return new Error('dominux control: path is required')
  const scope = options.scope ?? 'session',
    mode = options.mode ?? CONTROL_MODE,
    poll_ms = options.poll_ms ?? 10,
    clock = options.clock ?? real_timer
  const sock_options = options.sock_options ?? {}, connections = new Map()
  let listener = null
  let timer = null
  let running = false
  let uid = options.allowed_uid
  const peer_cred_of = options.peer_cred ?? ((fd) => sock.peer_cred(fd, sock_options)),
    close_fd = options.close ?? ((fd) => sock.close(fd, sock_options))
  const accept_fd = options.accept ?? ((fd) => sock.accept_unix(fd, sock_options))
  const recv_chunk = options.recv ?? ((fd, max) => sock.recv_chunk(fd, max, sock_options))
  const send_chunk = options.send ?? ((fd, bytes) => sock.send_bytes(fd, bytes, sock_options))
  const close_connection = async (conn) => {
    if (conn.closed) return null
    conn.closed = true
    connections.delete(conn.fd)
    await close_fd(conn.fd)
    return null
  }
  const flush_connection = async (conn) => {
    while (conn.out.length > 0 && !conn.closed) {
      const sent = await attempt(() => send_chunk(conn.fd, conn.out))
      if (sent instanceof Error) {
        if (sent.errno === sock.ERRNO.EAGAIN) return null
        await close_connection(conn)
        return null
      }
      conn.out = conn.out.subarray(Number(sent))
    }
    if (conn.closing && conn.out.length === 0 && conn.queue.length === 0 && !conn.processing) {
      await close_connection(conn)
    }
    return null
  }
  const queue_response = (conn, response) => {
    const bytes = encoder.encode(`${JSON.stringify(response)}\n`)
    const merged = new Uint8Array(conn.out.length + bytes.length)
    merged.set(conn.out, 0)
    merged.set(bytes, conn.out.length)
    conn.out = merged
  }
  const process_connection = async (conn) => {
    if (conn.processing || conn.closed) return null
    conn.processing = true
    while (conn.queue.length > 0 && !conn.closed) {
      const item = conn.queue.shift()
      if (item === null) {
        queue_response(conn, error_response(null, 'invalid-request', `line exceeds ${MAX_LINE} bytes`))
        conn.closing = true
      } else {
        const raw = parse_json(item)
        if (raw instanceof Error) queue_response(conn, error_response(null, 'invalid-request', 'invalid JSON line'))
        else queue_response(conn, await dispatch_request(raw, handler, options))
      }
      await flush_connection(conn)
    }
    conn.processing = false
    if (conn.closing && conn.out.length === 0 && !conn.closed) await close_connection(conn)
    return null
  }
  const read_connection = async (conn) => {
    for (;;) {
      if (conn.closed) return null
      const chunk = await attempt(() => recv_chunk(conn.fd, 8192))
      if (chunk instanceof Error) {
        await close_connection(conn)
        return null
      }
      if (chunk === null) break
      if (chunk.eof) {
        conn.closing = true
        break
      }
      conn.buffer += decoder.decode(chunk.bytes, { stream: true })
      let index = conn.buffer.indexOf('\n')
      while (index >= 0) {
        const line = conn.buffer.slice(0, index).replace(/\r$/, '')
        conn.buffer = conn.buffer.slice(index + 1)
        conn.queue.push(line.length > MAX_LINE ? null : line)
        index = conn.buffer.indexOf('\n')
      }
      if (conn.buffer.length > MAX_LINE) {
        conn.queue.push(null)
        conn.buffer = ''
        conn.closing = true
        break
      }
    }
    if (!conn.closed) await process_connection(conn)
    return null
  }
  const accept_new = async () => {
    for (;;) {
      const fd = await attempt(() => accept_fd(listener.fd))
      if (fd instanceof Error || fd === null) return null
      const cred = await attempt(() => peer_cred_of(fd))
      if (cred instanceof Error || !uid_allowed(cred.uid, uid, scope)) {
        await close_fd(fd)
        continue
      }
      connections.set(fd, {
        fd,
        buffer: '',
        queue: [],
        out: new Uint8Array(0),
        processing: false,
        closing: false,
        closed: false,
      })
    }
  }
  const tick = async () => {
    if (!running || listener === null) return null
    await accept_new()
    for (const conn of [...connections.values()]) {
      await read_connection(conn)
      if (!conn.closed) await flush_connection(conn)
    }
    return null
  }
  const schedule = () => {
    if (!running || timer !== null) return
    timer = clock.setTimeout(async () => {
      timer = null
      await tick()
      schedule()
    }, poll_ms)
  }
  const start = async () => {
    if (running) return null
    if (uid === undefined || uid === null) {
      const value = await sock.getuid(sock_options)
      uid = value instanceof Error ? -1 : value
    }
    const created = await create_listener_at({ name: 'service', path, mode, activation: 'eager' }, {
      ...options,
      stat: options.stat,
      probe_connect: options.probe_connect,
    })
    if (created.ok !== true) {
      const error = new Error(created.message ?? 'cannot bind control socket')
      error.code = created.code
      return error
    }
    if (created.state !== 'owned') {
      const error = new Error(`control socket ${path} is owned by another process`)
      error.code = 'control-socket-live'
      return error
    }
    listener = created.listener
    running = true
    if (options.auto_poll !== false) schedule()
    return null
  }
  const stop = async () => {
    running = false
    if (timer !== null) {
      clock.clearTimeout(timer)
      timer = null
    }
    for (const conn of [...connections.values()]) await close_connection(conn)
    if (listener !== null) {
      await close_fd(listener.fd)
      await Promise.resolve().then(() => (options.remove ?? remove)(listener.path)).catch(the_error)
      listener = null
    }
    return null
  }
  return {
    start,
    stop,
    tick,
    path: () => listener?.path ?? path,
    listening: () => running,
    fd: () => listener?.fd ?? null,
    connections: () => [...connections.values()],
  }
}
const transport_error = (message, code = 'not-running') => {
  const error = new Error(`dominux control: ${message}`)
  error.code = code
  return error
}
export const connect_control = async (pathOrOptions, options = {}) => {
  const opts = typeof pathOrOptions === 'string' ? { ...options, path: pathOrOptions } : { ...(pathOrOptions ?? {}) }
  if (typeof opts.path !== 'string' || opts.path === '') return transport_error('path is required', 'invalid-request')
  const sock_options = opts.sock_options ?? {}, timeout_ms = opts.timeout_ms ?? 30000
  const fd = await attempt(() =>
    (opts.connect_unix ?? ((target) => sock.connect_unix(target, sock_options)))(opts.path)
  )
  if (fd instanceof Error) {
    if (fd.errno === sock.ERRNO.ENOENT || fd.code === 'ENOENT') {
      return transport_error(`no control socket at ${opts.path}`, 'not-running')
    }
    if (fd.errno === sock.ERRNO.ECONNREFUSED || fd.code === 'ECONNREFUSED') {
      return transport_error(`control socket at ${opts.path} is stale`, 'not-running')
    }
    if (fd.errno === sock.ERRNO.EACCES || fd.errno === sock.ERRNO.EPERM || fd.code === 'EACCES') {
      return transport_error('permission denied', 'permission-denied')
    }
    return fd
  }
  const close_fd = opts.close ?? ((value) => sock.close(value, sock_options))
  const send_chunk = opts.send ?? ((value, bytes) => sock.send_all(value, bytes, { ...sock_options, timeout_ms }))
  const recv_chunk = opts.recv ?? ((value, max) => sock.recv_chunk(value, max, sock_options))
  const poll_ready = opts.poll ?? ((value, events, ms) => sock.poll_ready(value, events, ms, sock_options))
  let buffer = ''
  let next_id = 1
  let closed = false
  let chain = Promise.resolve()
  const read_line = async (remaining_ms) => {
    const deadline = Date.now() + remaining_ms
    for (;;) {
      const index = buffer.indexOf('\n')
      if (index >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, '')
        buffer = buffer.slice(index + 1)
        return line
      }
      const left = deadline - Date.now()
      if (left <= 0) return transport_error('request timed out', 'timeout')
      const ready = await attempt(() => poll_ready(fd, sock.POLLIN, Math.min(left, 10)))
      if (ready instanceof Error) return ready
      if (ready !== true) {
        await new Promise((resolve) => setTimeout(resolve, 1))
        continue
      }
      const chunk = await attempt(() => recv_chunk(fd, 8192))
      if (chunk instanceof Error) return chunk
      if (chunk === null) continue
      if (chunk.eof) return transport_error('control connection closed', 'failed')
      buffer += decoder.decode(chunk.bytes, { stream: true })
    }
  }
  const send_request = async (input, request_options = {}) => {
    if (closed) return transport_error('client is closed', 'failed')
    const raw = typeof input === 'string' ? { op: input, ...(request_options.params ?? {}) } : { ...(input ?? {}) }
    if (!Number.isInteger(raw.id)) raw.id = next_id++
    const sent = await attempt(() => send_chunk(fd, encoder.encode(`${JSON.stringify(raw)}\n`)))
    if (sent instanceof Error) return sent
    const text = await read_line(request_options.timeout_ms ?? timeout_ms)
    if (text instanceof Error) return text
    const parsed = parse_json(text)
    return parsed instanceof Error ? transport_error('invalid response JSON', 'failed') : parsed
  }
  const request = (input, request_options = {}) => {
    const task = chain.then(() => send_request(input, request_options))
    chain = task.then(noop, noop)
    return task
  }
  const call = async (op, params = {}, request_options = {}) => {
    const response = await request({ op, ...params }, request_options)
    if (response instanceof Error) return response
    if (response.ok === true) return response.result
    const error = new Error(response.error?.message ?? response.error?.code ?? 'control request failed')
    error.code = response.error?.code ?? 'failed'
    error.response = response
    return error
  }
  const close = async () => {
    if (closed) return null
    closed = true
    await chain
    return Promise.resolve().then(() => close_fd(fd)).catch(noop)
  }
  return {
    path: opts.path,
    fd,
    request,
    call,
    close,
    list: (request_options) => call('list', {}, request_options),
    status: (name, request_options) => call('status', { name }, request_options),
    start: (name, request_options) => call('start', { name }, request_options),
    stop: (name, request_options) => call('stop', { name }, request_options),
    restart: (name, request_options) => call('restart', { name }, request_options),
    reload: (request_options) => call('reload', {}, request_options),
    log: (name, log_options = {}, request_options) => call('log', { name, ...log_options }, request_options),
  }
}
export const control_request = async (path, request, options = {}) => {
  const client = await connect_control(path, options)
  if (client instanceof Error) return client
  try {
    return await client.request(request, options)
  } finally {
    await client.close()
  }
}
