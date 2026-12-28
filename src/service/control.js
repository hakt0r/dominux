// control — the supervisor's JSON-lines control socket (server and client).

import { remove } from 'rt:io'
import { create_listener_at } from './activation.js'
import * as sock from '../backend/sock.js'

export const MAX_LINE = 64 * 1024
export const CONTROL_MODE = 0o600
export const CONTROL_OPS = Object.freeze(['list', 'status', 'start', 'stop', 'restart', 'reload', 'log'])
export const NAMED_OPS = new Set(['status', 'start', 'stop', 'restart', 'log'])
export const DEFAULT_LOG_LINES = 20

const the_error = (error) => error
const noop = () => {}
const decoder = new TextDecoder()
const encoder = new TextEncoder()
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
  if (!is_plain(raw)) return { ok: false, id: null, code: 'invalid-request', message: 'request must be a JSON object' }
  const id = Number.isInteger(raw.id) ? raw.id : null
  if (id === null) return { ok: false, id: null, code: 'invalid-request', message: 'request id must be an integer' }
  if (typeof raw.op !== 'string' || !CONTROL_OPS.includes(raw.op)) {
    return { ok: false, id, code: 'unknown-op', message: `unknown control op ${String(raw.op)}` }
  }
  if (NAMED_OPS.has(raw.op)) {
    if (typeof raw.name !== 'string' || raw.name === '') {
      return { ok: false, id, code: 'invalid-request', message: `op ${raw.op} requires a service name` }
    }
  }
  if (raw.scope !== undefined && raw.scope !== 'user' && raw.scope !== 'system') {
    return { ok: false, id, code: 'invalid-request', message: 'scope must be user or system' }
  }
  if (raw.lines !== undefined && (!Number.isInteger(raw.lines) || raw.lines <= 0 || raw.lines > 10000)) {
    return { ok: false, id, code: 'invalid-request', message: 'lines must be a positive integer' }
  }
  return {
    ok: true,
    request: {
      id,
      op: raw.op,
      name: raw.name,
      scope: raw.scope,
      lines: raw.lines ?? DEFAULT_LOG_LINES,
    },
  }
}

const method_of = (control, op) => (typeof control?.[op] === 'function' ? control[op].bind(control) : null)

const failure_of = (id, error) => {
  if (error instanceof Error) return error_response(id, error_code_of(error), error.message)
  return error_response(id, 'failed', String(error))
}

const resolve_result = async (id, op, control, request, options) => {
  const method = method_of(control, op)
  if (method === null) return error_response(id, 'not-managable', `op ${op} is not available`)
  const args = op === 'list' || op === 'reload'
    ? []
    : op === 'log' ? [request.name, { lines: request.lines }] : [request.name]
  const value = await Promise.resolve().then(() => method(...args)).catch(the_error)
  if (value instanceof Error) return failure_of(id, value)
  if (op === 'status' && (value === null || value === undefined)) {
    return error_response(id, 'unknown-unit', `unknown service unit ${request.name}`)
  }
  return ok_response(id, value)
}

export const dispatch_request = async (raw, control, options = {}) => {
  const checked = validate_request(raw)
  if (checked.ok !== true) return error_response(checked.id, checked.code, checked.message)
  return resolve_result(checked.request.id, checked.request.op, control, checked.request, options)
}

export const encode_response_line = (response) => `${JSON.stringify(response)}\n`

const uid_allowed = (uid, allowed, scope) =>
  uid === allowed || (scope === 'system' && uid === 0)

const create_connection = (fd) => ({
  fd,
  buffer: '',
  queue: [],
  out: new Uint8Array(0),
  processing: false,
  closing: false,
  closed: false,
})

export const create_control_server = async (options = {}) => {
  const handler = options.control ?? options.handler ?? options.handlers ?? options.ops ?? {}
  const path = options.path
  if (typeof path !== 'string' || path === '') return new Error('dominux control: path is required')
  const scope = options.scope ?? 'session'
  const mode = options.mode ?? CONTROL_MODE
  const poll_ms = options.poll_ms ?? 10
  const clock = options.clock ?? real_timer
  const sock_options = options.sock_options ?? {}
  const connections = new Map()
  let listener = null
  let timer = null
  let running = false
  let uid = options.allowed_uid

  const peer_cred_of = options.peer_cred ?? ((fd) => sock.peer_cred(fd, sock_options))
  const close_fd = options.close ?? ((fd) => sock.close(fd, sock_options))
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
      const sent = await Promise.resolve().then(() => send_chunk(conn.fd, conn.out)).catch(the_error)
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
    const bytes = encoder.encode(encode_response_line(response))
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
      const chunk = await Promise.resolve().then(() => recv_chunk(conn.fd, 8192)).catch(the_error)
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
      const fd = await Promise.resolve().then(() => accept_fd(listener.fd)).catch(the_error)
      if (fd instanceof Error || fd === null) return null
      const cred = await Promise.resolve().then(() => peer_cred_of(fd)).catch(the_error)
      const allowed = !(cred instanceof Error) && uid_allowed(cred.uid, uid, scope)
      if (!allowed) {
        await close_fd(fd)
        continue
      }
      connections.set(fd, create_connection(fd))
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
    const created = await create_listener_at(
      { name: 'service', path, mode, activation: 'eager' },
      { ...options, stat: options.stat, probe_connect: options.probe_connect },
    )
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
  const sock_options = opts.sock_options ?? {}
  const timeout_ms = opts.timeout_ms ?? 30000
  const connect = opts.connect_unix ?? ((target) => sock.connect_unix(target, sock_options))
  const fd = await Promise.resolve().then(() => connect(opts.path)).catch(the_error)
  if (fd instanceof Error) {
    if (fd.errno === sock.ERRNO.ENOENT || fd.code === 'ENOENT') return transport_error(`no control socket at ${opts.path}`, 'not-running')
    if (fd.errno === sock.ERRNO.ECONNREFUSED || fd.code === 'ECONNREFUSED') return transport_error(`control socket at ${opts.path} is stale`, 'not-running')
    if (fd.errno === sock.ERRNO.EACCES || fd.errno === sock.ERRNO.EPERM || fd.code === 'EACCES') return transport_error('permission denied', 'permission-denied')
    return fd
  }
  const close_fd = opts.close ?? ((value) => sock.close(value, sock_options))
  const send_chunk = opts.send ?? ((value, bytes) => sock.send_all(value, bytes, { ...sock_options, timeout_ms }))
  const recv_chunk = opts.recv ?? ((value, max) => sock.recv_chunk(value, max, sock_options))
  const poll_ready = opts.poll ?? ((value, events, ms) => sock.poll_ready(value, events, ms, sock_options))
  const poll_ms = opts.poll_ms ?? 10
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
      const ready = await Promise.resolve().then(() => poll_ready(fd, sock.POLLIN, Math.min(left, 10))).catch(the_error)
      if (ready instanceof Error) return ready
      if (ready !== true) {
        await new Promise((resolve) => setTimeout(resolve, 1))
        continue
      }
      const chunk = await Promise.resolve().then(() => recv_chunk(fd, 8192)).catch(the_error)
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
    const line = `${JSON.stringify(raw)}\n`
    const sent = await Promise.resolve().then(() => send_chunk(fd, encoder.encode(line))).catch(the_error)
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

export const create_control_client = connect_control
export const open_control_client = connect_control
export const create_client = connect_control
export const create_server = create_control_server
export const control_server = create_control_server

export const control_request = async (path, request, options = {}) => {
  const client = await connect_control(path, options)
  if (client instanceof Error) return client
  try {
    return await client.request(request, options)
  } finally {
    await client.close()
  }
}

export const control_call = async (path, op, params = {}, options = {}) => {
  const client = await connect_control(path, options)
  if (client instanceof Error) return client
  try {
    return await client.call(op, params, options)
  } finally {
    await client.close()
  }
}

export const control_socket_path = (roots) => `${roots?.runtime ?? roots}/service.sock`
