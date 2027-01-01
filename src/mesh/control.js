import { as_error, attempt, noop } from '../async.js'
import { is_object } from './checks.js'
import { chmod, mkdir, remove } from 'rt:io'
import { load_socket_ops, own_bytes, stream_ops_for } from './transport.js'
export const CONTROL_MAX_LINE_BYTES = 64 * 1024
export const CONTROL_MAX_RESPONSE_BYTES = 1024 * 1024
const CONTROL_TIMEOUT_MS = 2000
const CONNECT_TIMEOUT = Symbol('mesh.control.connect')
const is_timeout = (error) =>
  error?.name === 'TimeoutError' || error?.name === 'TimedOut' || error?.code === 'ETIMEDOUT'
const is_abort = (error) => error?.name === 'AbortError' || error?.code === 'ABORT_ERR'
const dirname_of = (path) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
export const control_path = (runtime) => `${String(runtime ?? '')}/mesh/control`
export const parse_control_line = (line) => {
  if (typeof line !== 'string') return { ok: false, errors: ['control line must be text'] }
  if (line.length > CONTROL_MAX_LINE_BYTES) {
    return { ok: false, errors: [`control line exceeds ${CONTROL_MAX_LINE_BYTES} bytes`] }
  }
  const text = line.trim()
  if (text === '') return { ok: false, errors: ['control line is empty'] }
  let parsed = null
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    return { ok: false, errors: [`invalid control JSON: ${error.message}`] }
  }
  if (!is_object(parsed)) return { ok: false, errors: ['control request must be a JSON object'] }
  if (typeof parsed.op !== 'string' || parsed.op.trim() === '') {
    return { ok: false, errors: ['control op must be a non-empty string'] }
  }
  return { ok: true, request: { ...parsed, op: parsed.op.trim() } }
}
export const encode_control_response = (response) => {
  try {
    return `${JSON.stringify(response)}\n`
  } catch (error) {
    return `${
      JSON.stringify({ id: response?.id ?? null, ok: false, error: `response is not serializable: ${error.message}` })
    }\n`
  }
}
const ok_response = (id, result) => {
  if (result instanceof Error) return { id, ok: false, error: result.message, errors: [result.message] }
  if (result === undefined || result === null) return { id, ok: true }
  if (is_object(result) && result.ok === false) {
    const errors = Array.isArray(result.errors) ? result.errors : result.error ? [result.error] : ['request failed']
    return { ...result, id, ok: false, error: result.error ?? errors[0], errors }
  }
  const record = is_object(result) ? result : {}
  return { ...record, id, ok: true }
}
const CONTROL_OPS = Object.freeze({
  status: (manager) => manager.status(),
  list: (manager) => manager.list(),
  share: (manager, request) =>
    manager.share({ window: request.window, peers: request.peers, clipboard: request.clipboard }),
  unshare: (manager, request) => manager.unshare({ window: request.window }),
  open: (manager, request) => manager.open({ peer: request.peer, window: request.window }),
  move: (manager, request) => manager.move({ window: request.window, to: request.to }),
  log: (manager, request) => manager.log({ limit: request.limit }),
  ping: () => ({ pong: true }),
})
export const handle_control_request = async (manager, request) => {
  const id = is_object(request) ? request.id ?? null : null
  if (!is_object(request)) {
    return { id, ok: false, error: 'control request must be an object', errors: ['control request must be an object'] }
  }
  if (typeof request.op !== 'string' || request.op === '') {
    return { id, ok: false, error: 'control op is required', errors: ['control op is required'] }
  }
  const action = CONTROL_OPS[request.op]
  if (action === undefined) {
    return { id, ok: false, error: `unknown control op ${request.op}`, errors: [`unknown control op ${request.op}`] }
  }
  if (manager === null || manager === undefined) {
    return { id, ok: false, error: 'mesh manager is unavailable', errors: ['mesh manager is unavailable'] }
  }
  const result = await attempt(() => action(manager, request))
  return ok_response(id, result)
}
const concat_bytes = (left, right) => {
  if (left.length === 0) return right
  const out = new Uint8Array(left.length + right.length)
  out.set(left, 0)
  out.set(right, left.length)
  return out
}
const take_line = (buffer) => {
  const index = buffer.indexOf(0x0a)
  if (index < 0) return null
  return { line: buffer.slice(0, index), rest: buffer.slice(index + 1) }
}
const release_fds = (socket, fds) => {
  for (const fd of Array.isArray(fds) ? fds : []) {
    if (!Number.isInteger(fd) || fd < 0) continue
    if (typeof socket.closeFd === 'function') attempt(() => socket.closeFd(fd)).catch(noop)
  }
}
const write_all = async (socket, bytes, timeout_ms = CONTROL_TIMEOUT_MS) => {
  const deadline = Date.now() + timeout_ms
  let offset = 0
  while (offset < bytes.length) {
    const left = deadline - Date.now()
    if (left <= 0) return new Error('mesh control: write timed out')
    const written = await attempt(() =>
      socket.sendmsg(bytes.subarray(offset), [], { timeout: Math.max(1, Math.ceil(left)) })
    )
    if (written instanceof Error) {
      if (is_timeout(written)) return new Error('mesh control: write timed out')
      return written
    }
    if (!Number.isInteger(written) || written <= 0) return new Error('mesh control: write made no progress')
    offset += Math.min(written, bytes.length - offset)
  }
  return null
}
const finish_client = async (state, client) => {
  if (client.closed) return
  client.closed = true
  state.clients.delete(client.id)
  client.abort.abort()
  await attempt(() => client.socket.close()).catch(noop)
}
const close_client = async (state, client) => {
  if (client.closed) return
  client.abort.abort()
  if (client.done !== null) await attempt(() => client.done).catch(noop)
  await finish_client(state, client)
}
const respond = async (state, client, response) => {
  const text = encode_control_response(response)
  const bytes = new TextEncoder().encode(text)
  const error = await write_all(client.socket, bytes)
  if (error instanceof Error) await close_client(state, client)
}
const process_line = async (state, client, line_bytes) => {
  if (line_bytes.length === 0) return
  const text = new TextDecoder().decode(line_bytes).replace(/\r$/, '')
  if (text.trim() === '') return
  const parsed = parse_control_line(text)
  if (!parsed.ok) {
    await respond(state, client, { id: null, ok: false, error: parsed.errors[0], errors: parsed.errors })
    return
  }
  const result = await attempt(() => state.handler(parsed.request))
  const response = result instanceof Error
    ? { id: parsed.request.id ?? null, ok: false, error: result.message, errors: [result.message] }
    : result
  const with_id = is_object(response) && response.id === undefined
    ? { id: parsed.request.id ?? null, ...response }
    : response
  await respond(state, client, with_id)
}
const drain_lines = async (state, client) => {
  for (;;) {
    const split = take_line(client.pending)
    if (split === null) break
    client.pending = split.rest
    if (split.line.length > CONTROL_MAX_LINE_BYTES) {
      await respond(state, client, {
        id: null,
        ok: false,
        error: `control line exceeds ${CONTROL_MAX_LINE_BYTES} bytes`,
        errors: ['control line exceeds limit'],
      })
      return true
    }
    await process_line(state, client, split.line)
    if (client.closed) return true
    if (!state.active) return true
  }
  if (client.pending.length > CONTROL_MAX_LINE_BYTES) {
    await respond(state, client, {
      id: null,
      ok: false,
      error: `control line exceeds ${CONTROL_MAX_LINE_BYTES} bytes`,
      errors: ['control line exceeds limit'],
    })
    return true
  }
  return false
}
const handle_client = async (state, client) => {
  while (state.active && !client.closed) {
    const message = await attempt(() => client.socket.recvmsg({ signal: client.abort.signal }))
    if (message instanceof Error) break
    if (message === null || message === undefined) break
    release_fds(client.socket, message.fds)
    const chunk = own_bytes(message.data)
    if (chunk.length === 0) {
      if (Array.isArray(message.fds) && message.fds.length > 0) continue
      break
    }
    client.pending = concat_bytes(client.pending, chunk)
    const overflowed = await drain_lines(state, client)
    if (overflowed) break
  }
  await finish_client(state, client)
}
const accept_loop = async (state) => {
  while (state.active) {
    const accepted = await attempt(() => state.listener.accept({ signal: state.abort.signal }))
    if (accepted instanceof Error) {
      if (state.active && !is_abort(accepted)) state.emit_error(accepted)
      return
    }
    if (!state.active) return
    if (accepted === null || accepted === undefined) continue
    const client = {
      id: state.next_client++,
      socket: accepted,
      pending: new Uint8Array(0),
      closed: false,
      abort: new AbortController(),
      done: null,
    }
    state.clients.set(client.id, client)
    const on_client_error = () => finish_client(state, client)
    client.done = handle_client(state, client).catch(on_client_error)
  }
}
const ensure_socket_dir = async (path) => {
  const dir = dirname_of(path)
  if (dir !== '' && dir !== '/') {
    await mkdir(dir).catch(noop)
    await chmod(dir, 0o700).catch(noop)
  }
}
const make_handler = (options) => {
  if (typeof options.handler === 'function') return options.handler
  return (request) => handle_control_request(options.manager, request)
}
const unix_listen_of = (stream_ops) => {
  if (typeof stream_ops.unix_listen === 'function') return (options) => stream_ops.unix_listen(options)
  return (options) => stream_ops.listen_unix(options)
}
const bind_control = async (stream_ops, options) => {
  if (Number.isInteger(options.fd) && options.fd >= 0) {
    let listener = typeof stream_ops.adopt_listener === 'function' ? stream_ops.adopt_listener(options.fd) : null
    if (listener instanceof Error) return listener
    if (listener === null || listener === undefined) {
      if (typeof stream_ops.unix_listen !== 'function') {
        return new Error('mesh control: inherited fd cannot be adopted')
      }
      const made = await attempt(() => stream_ops.unix_listen({ fd: options.fd, path: options.path }))
      if (made instanceof Error) return made
      listener = made
    }
    if (typeof options.path === 'string' && options.path !== '') await chmod(options.path, 0o600).catch(noop)
    return { ok: true, listener, standalone: false }
  }
  if (typeof options.path !== 'string' || options.path === '') return new Error('mesh control: socket path is required')
  await ensure_socket_dir(options.path)
  await remove(options.path).catch(noop)
  const listen = unix_listen_of(stream_ops)
  const listener = await attempt(() =>
    listen({ path: options.path, mode: 0o600, backlog: options.backlog ?? 16 })
  )
  if (listener instanceof Error) return listener
  if (listener === null || listener === undefined || typeof listener.accept !== 'function') {
    return new Error('mesh control: listen_unix did not return a socket')
  }
  await chmod(options.path, 0o600).catch(noop)
  return { ok: true, listener, standalone: true }
}
const close_server = async (server) => {
  const state = server.state
  if (state.closed) return
  state.closed = true
  state.active = false
  state.abort.abort()
  if (state.loop_done !== null) await attempt(() => state.loop_done).catch(noop)
  await attempt(() => state.listener.close()).catch(noop)
  await Promise.all([...state.clients.values()].map((client) => close_client(state, client)))
  if (state.standalone && server.path !== null) await remove(server.path).catch(noop)
}
export const create_control_server = async (options = {}) => {
  const ops = await load_socket_ops(options)
  if (ops instanceof Error) return ops
  if (!Number.isInteger(options.fd) && (typeof options.path !== 'string' || options.path === '')) {
    return new Error('mesh control: path or inherited fd is required')
  }
  const stream_ops = stream_ops_for(ops)
  if (stream_ops === null || typeof stream_ops !== 'object') return new Error('mesh control: socket ops are required')
  const bound = await bind_control(stream_ops, options)
  if (bound instanceof Error) return bound
  const state = {
    listener: bound.listener,
    fd: bound.listener.fd ?? (Number.isInteger(options.fd) ? options.fd : -1),
    path: typeof options.path === 'string' ? options.path : null,
    standalone: bound.standalone,
    active: true,
    closed: false,
    clients: new Map(),
    next_client: 1,
    handler: make_handler(options),
    errors: new Set(),
    loop_done: null,
    abort: new AbortController(),
  }
  state.emit_error = (error) => {
    for (const handler of [...state.errors]) handler(error)
  }
  const on_loop_error = (error) => state.emit_error(as_error(error))
  state.loop_done = accept_loop(state).catch(on_loop_error)
  const server = {
    fd: state.fd,
    path: state.path,
    get closed() {
      return state.closed
    },
    clients: () => state.clients.size,
    on_error: (handler) => {
      if (typeof handler !== 'function') return noop
      state.errors.add(handler)
      return () => state.errors.delete(handler)
    },
    close: () => close_server(server),
  }
  server.state = state
  return server
}
const read_response = async (socket, timeout_ms, max_bytes) => {
  const deadline = Date.now() + timeout_ms
  let buffer = new Uint8Array(0)
  while (Date.now() <= deadline) {
    const left = deadline - Date.now()
    if (left <= 0) break
    const message = await attempt(() => socket.recvmsg({ timeout: Math.max(1, Math.ceil(left)) }))
    if (message instanceof Error) {
      if (is_timeout(message)) return new Error('mesh control: response timed out')
      return message
    }
    if (message === null || message === undefined) return new Error('mesh control: socket closed before response')
    release_fds(socket, message.fds)
    const chunk = own_bytes(message.data)
    if (chunk.length === 0) {
      if (Array.isArray(message.fds) && message.fds.length > 0) continue
      return new Error('mesh control: socket closed before response')
    }
    buffer = concat_bytes(buffer, chunk)
    if (buffer.length > max_bytes) return new Error(`mesh control: response exceeds ${max_bytes} bytes`)
    const split = take_line(buffer)
    if (split !== null) return decode_response(split.line)
  }
  return new Error('mesh control: response timed out')
}
const decode_response = (line_bytes) => {
  let parsed = null
  try {
    parsed = JSON.parse(new TextDecoder().decode(line_bytes))
  } catch (error) {
    return new Error(`mesh control: invalid response JSON: ${error.message}`)
  }
  return is_object(parsed) ? parsed : new Error('mesh control: response must be a JSON object')
}
const connect_control = async (stream_ops, path, timeout_ms) => {
  const connect = typeof stream_ops.unix_connect === 'function'
    ? (options) => stream_ops.unix_connect(options)
    : typeof stream_ops.connect_unix === 'function'
    ? (options) => stream_ops.connect_unix(options)
    : null
  if (connect === null) return new Error('mesh control: unix sockets are unavailable')
  const pending = attempt(() => connect({ path, timeout_ms }))
  let timer = null
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(CONNECT_TIMEOUT), timeout_ms)
  })
  const result = await Promise.race([pending, timeout])
  if (timer !== null) clearTimeout(timer)
  if (result === CONNECT_TIMEOUT) {
    pending.then((late) => {
      if (late instanceof Error || late === null || late === undefined) return
      if (typeof late.close === 'function') attempt(() => late.close()).catch(noop)
    }, noop)
    return new Error('mesh control: connect timed out')
  }
  if (result instanceof Error) return result
  if (result === null || result === undefined) return new Error('mesh control: connect failed')
  if (typeof result.sendmsg !== 'function' || typeof result.recvmsg !== 'function') {
    return new Error('mesh control: connect failed')
  }
  return result
}
export const control_request = async (options = {}) => {
  if (!is_object(options.request)) return new Error('mesh control: request must be an object')
  if (typeof options.path !== 'string' || options.path === '') return new Error('mesh control: socket path is required')
  const ops = await load_socket_ops(options)
  if (ops instanceof Error) return ops
  const timeout_ms = Number.isInteger(options.timeout_ms) && options.timeout_ms > 0
    ? options.timeout_ms
    : CONTROL_TIMEOUT_MS
  const stream_ops = stream_ops_for(ops)
  if (stream_ops === null || typeof stream_ops !== 'object') return new Error('mesh control: socket ops are required')
  const socket = await connect_control(stream_ops, options.path, timeout_ms)
  if (socket instanceof Error) return socket
  const line = new TextEncoder().encode(`${JSON.stringify(options.request)}\n`)
  const written = await write_all(socket, line, timeout_ms)
  if (written instanceof Error) {
    await attempt(() => socket.close()).catch(noop)
    return written
  }
  const max_bytes = options.max_response_bytes ?? CONTROL_MAX_RESPONSE_BYTES
  const response = await read_response(socket, timeout_ms, max_bytes)
  await attempt(() => socket.close()).catch(noop)
  return response
}
