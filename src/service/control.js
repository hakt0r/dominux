import { remove } from 'rt:io'
import { unix } from 'rt:net'
import { uid as runtime_uid, waitAny } from 'rt:os'
import { create_listener_at } from './activation.js'
import { attempt, noop, the_error } from '../async.js'
export const MAX_LINE = 64 * 1024
const CONTROL_MODE = 0o600
const READ_EVENTS = 1 | 8 | 16 | 0x2000
const WRITE_EVENTS = 4 | 8 | 16 | 0x2000
const SEND_TIMEOUT_MS = 50
export const CONTROL_OPS = Object.freeze(['list', 'status', 'start', 'stop', 'restart', 'reload', 'log'])
const NAMED_OPS = new Set(['status', 'start', 'stop', 'restart', 'log'])
const DEFAULT_LOG_LINES = 20
const decoder = new TextDecoder(), encoder = new TextEncoder()
const is_ready_error = (error) =>
  error?.name === 'TimeoutError' || error?.name === 'TimedOut' || error?.code === 'ETIMEDOUT' ||
  error?.code === 'EAGAIN' || error?.code === 'WouldBlock' || error?.code === 'Busy'
const is_abort = (error) => error?.name === 'AbortError' || error?.code === 'ABORT_ERR'
const bytes_of = (data) => {
  if (data === null || data === undefined) return new Uint8Array(0)
  if (typeof data.retain === 'function') return data.retain()
  if (data instanceof Uint8Array) return data.slice()
  return new Uint8Array(data)
}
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
const close_connection = async (state, conn) => {
  if (conn.closed) return null
  conn.closed = true
  conn.closing = true
  conn.abort.abort()
  state.connections.delete(conn.fd)
  if (!conn.socket.closed) await attempt(() => conn.socket.close()).catch(noop)
  return null
}
const queue_response = (conn, response) => {
  const bytes = encoder.encode(`${JSON.stringify(response)}\n`)
  const merged = new Uint8Array(conn.out.length + bytes.length)
  merged.set(conn.out, 0)
  merged.set(bytes, conn.out.length)
  conn.out = merged
}
const flush_connection = async (state, conn) => {
  while (conn.out.length > 0 && !conn.closed && state.running) {
    const sent = await attempt(() => conn.socket.sendmsg(conn.out, [], { timeout: SEND_TIMEOUT_MS }))
    if (sent instanceof Error) {
      if (is_ready_error(sent)) {
        const ready = await attempt(() =>
          waitAny([{ fd: conn.fd, events: WRITE_EVENTS }], { signal: conn.abort.signal })
        )
        if (ready instanceof Error || !Array.isArray(ready) || ready.length === 0) return null
        continue
      }
      await close_connection(state, conn)
      return null
    }
    const count = Number(sent)
    if (!Number.isFinite(count) || count <= 0) return null
    conn.out = conn.out.subarray(count)
  }
  return null
}
const process_connection = async (state, conn) => {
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
      else queue_response(conn, await dispatch_request(raw, state.handler, state.options))
    }
    await flush_connection(state, conn)
  }
  conn.processing = false
  if (conn.closed) return null
  if (conn.closing && conn.out.length === 0 && conn.queue.length === 0) await close_connection(state, conn)
  return null
}
const connection_loop = async (state, conn) => {
  while (state.running && !conn.closed && !conn.closing) {
    const outcome = await attempt(() => conn.socket.recvmsg({ signal: conn.abort.signal }))
    if (!state.running || conn.closed) break
    if (outcome instanceof Error) {
      if (is_abort(outcome)) continue
      await close_connection(state, conn)
      return null
    }
    if (outcome === null || outcome === undefined) {
      conn.closing = true
      break
    }
    const fds = Array.isArray(outcome.fds) ? outcome.fds : []
    for (const fd of fds) await attempt(() => unix.closeFd(fd))
    const bytes = bytes_of(outcome.data)
    if (bytes.length === 0) continue
    conn.buffer += decoder.decode(bytes, { stream: true })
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
    }
    await process_connection(state, conn)
    if (conn.closing) break
  }
  if (!conn.closed) await process_connection(state, conn)
  if (!conn.closed && conn.queue.length === 0 && conn.out.length === 0) await close_connection(state, conn)
  return null
}
const accept_loop = async (state) => {
  while (state.running && !state.stop.signal.aborted) {
    const ready = await attempt(() =>
      waitAny([{ fd: state.listener.fd, events: READ_EVENTS }], { signal: state.stop.signal })
    )
    if (!state.running) break
    if (ready instanceof Error) {
      if (is_abort(ready)) continue
      break
    }
    if (ready.length === 0) continue
    while (state.running) {
      const socket = await attempt(() => state.listener.handle.accept({ timeout: 0 }))
      if (socket instanceof Error || socket === null || socket === undefined) break
      const cred = await attempt(() => socket.peerCred())
      if (cred instanceof Error || !uid_allowed(cred.uid, state.uid, state.scope)) {
        await attempt(() => socket.close())
        continue
      }
      const conn = {
        fd: socket.fd,
        socket,
        buffer: '',
        queue: [],
        out: new Uint8Array(0),
        processing: false,
        closing: false,
        closed: false,
        abort: new AbortController(),
      }
      state.connections.set(socket.fd, conn)
      const task = connection_loop(state, conn).catch(the_error)
      state.tasks.add(task)
      task.finally(() => state.tasks.delete(task))
    }
  }
}
export const create_control_server = async (options = {}) => {
  const handler = options.control ?? options.handler ?? options.handlers ?? options.ops ?? {}, path = options.path
  if (typeof path !== 'string' || path === '') return new Error('dominux control: path is required')
  const scope = options.scope ?? 'session',
    mode = options.mode ?? CONTROL_MODE
  let uid = options.allowed_uid
  const state = {
    running: false,
    listener: null,
    connections: new Map(),
    tasks: new Set(),
    handler,
    options,
    scope,
    uid,
    stop: new AbortController(),
    accept_task: null,
  }
  const start = async () => {
    if (state.running) return null
    if (uid === undefined || uid === null) {
      const value = await attempt(() => runtime_uid())
      uid = value instanceof Error ? -1 : value
      state.uid = uid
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
    state.listener = created.listener
    state.running = true
    state.accept_task = accept_loop(state).catch(the_error)
    return null
  }
  const stop = async () => {
    state.running = false
    state.stop.abort()
    for (const conn of state.connections.values()) conn.abort.abort()
    const accept = state.accept_task
    state.accept_task = null
    if (accept !== null) await attempt(() => accept)
    await Promise.allSettled([...state.tasks])
    for (const conn of [...state.connections.values()]) await close_connection(state, conn)
    if (state.listener !== null) {
      await attempt(() => state.listener.handle.close())
      await Promise.resolve().then(() => (options.remove ?? remove)(state.listener.path)).catch(the_error)
      state.listener = null
    }
    return null
  }
  return {
    start,
    stop,
    tick: async () => null,
    path: () => state.listener?.path ?? path,
    listening: () => state.running,
    fd: () => state.listener?.fd ?? null,
    connections: () => [...state.connections.values()],
  }
}
const transport_error = (message, code = 'not-running') => {
  const error = new Error(`dominux control: ${message}`)
  error.code = code
  return error
}
const is_timeout = (error) => error?.name === 'TimeoutError' || error?.name === 'TimedOut' || error?.code === 'ETIMEDOUT'
const connect_failure = (path, error) => {
  const code = typeof error?.code === 'string' ? error.code : '', errno = Number(error?.errno)
  if (code === 'ENOENT' || errno === 2) return transport_error(`no control socket at ${path}`, 'not-running')
  if (code === 'ECONNREFUSED' || errno === 111) return transport_error(`control socket at ${path} is stale`, 'not-running')
  if (code === 'EACCES' || code === 'EPERM' || errno === 13 || errno === 1) {
    return transport_error('permission denied', 'permission-denied')
  }
  return error instanceof Error ? error : transport_error(String(error))
}
export const connect_control = async (pathOrOptions, options = {}) => {
  const opts = typeof pathOrOptions === 'string' ? { ...options, path: pathOrOptions } : { ...(pathOrOptions ?? {}) }
  if (typeof opts.path !== 'string' || opts.path === '') return transport_error('path is required', 'invalid-request')
  const timeout_ms = opts.timeout_ms ?? 30000
  const connect = typeof opts.connect_unix === 'function'
    ? opts.connect_unix
    : (target) => unix.connect({ path: target })
  const sock = await attempt(() => connect(opts.path))
  if (sock instanceof Error) return connect_failure(opts.path, sock)
  if (sock === null || sock === undefined) return transport_error(`cannot connect to ${opts.path}`, 'not-running')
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
      const message = await attempt(() => sock.recvmsg({ timeout: Math.max(1, Math.ceil(left)) }))
      if (message instanceof Error) {
        if (is_timeout(message)) return transport_error('request timed out', 'timeout')
        return message
      }
      if (message === null || message === undefined) {
        return transport_error('control connection closed', 'failed')
      }
      const fds = Array.isArray(message.fds) ? message.fds : []
      for (const fd of fds) await attempt(() => (sock.closeFd ? sock.closeFd(fd) : unix.closeFd(fd)))
      const bytes = bytes_of(message.data)
      if (bytes.length === 0) {
        if (fds.length === 0) return transport_error('control connection closed', 'failed')
        continue
      }
      buffer += decoder.decode(bytes, { stream: true })
    }
  }
  const send_request = async (input, request_options = {}) => {
    if (closed) return transport_error('client is closed', 'failed')
    const raw = typeof input === 'string' ? { op: input, ...(request_options.params ?? {}) } : { ...(input ?? {}) }
    if (!Number.isInteger(raw.id)) raw.id = next_id++
    const bytes = encoder.encode(`${JSON.stringify(raw)}\n`)
    const sent = await attempt(() =>
      sock.sendmsg(bytes, [], { timeout: Math.max(1, Math.ceil(request_options.timeout_ms ?? timeout_ms)) })
    )
    if (sent instanceof Error) return is_timeout(sent) ? transport_error('request timed out', 'timeout') : sent
    if (!(Number(sent) > 0)) return transport_error('control connection closed', 'failed')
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
    await attempt(() => sock.close())
    return null
  }
  return {
    path: opts.path,
    fd: sock.fd ?? null,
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
