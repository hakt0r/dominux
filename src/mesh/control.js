// control — newline-delimited JSON on <runtime>/mesh/control (or an inherited
// listening fd from the service manager). Owner-only permissions, 64 KiB line
// cap, request/response mirroring SUBSYSTEMS control sockets.

import { chmod, mkdir, remove } from 'rt:io'
import { POLL_READ, POLL_WRITE, load_socket_ops } from './transport.js'

export const CONTROL_MAX_LINE_BYTES = 64 * 1024
export const CONTROL_MAX_RESPONSE_BYTES = 1024 * 1024
const CONTROL_WAIT_MS = 2
const CONTROL_TIMEOUT_MS = 2000
const the_error = (error) => error
const the_noop = () => {}
const sleep_ms = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const is_object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const dirname_of = (path) => path.slice(0, Math.max(0, path.lastIndexOf('/')))

export const control_path = (runtime) => `${String(runtime ?? '')}/mesh/control`

export const parse_control_line = (line) => {
  if (typeof line !== 'string') return { ok: false, errors: ['control line must be text'] }
  if (line.length > CONTROL_MAX_LINE_BYTES) return { ok: false, errors: [`control line exceeds ${CONTROL_MAX_LINE_BYTES} bytes`] }
  const text = line.trim()
  if (text === '') return { ok: false, errors: ['control line is empty'] }
  let parsed = null
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    return { ok: false, errors: [`invalid control JSON: ${error.message}`] }
  }
  if (!is_object(parsed)) return { ok: false, errors: ['control request must be a JSON object'] }
  if (typeof parsed.op !== 'string' || parsed.op.trim() === '') return { ok: false, errors: ['control op must be a non-empty string'] }
  return { ok: true, request: { ...parsed, op: parsed.op.trim() } }
}

export const encode_control_response = (response) => {
  try {
    return `${JSON.stringify(response)}\n`
  } catch (error) {
    return `${JSON.stringify({ id: response?.id ?? null, ok: false, error: `response is not serializable: ${error.message}` })}\n`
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
  share: (manager, request) => manager.share({ window: request.window, peers: request.peers, clipboard: request.clipboard }),
  unshare: (manager, request) => manager.unshare({ window: request.window }),
  open: (manager, request) => manager.open({ peer: request.peer, window: request.window }),
  move: (manager, request) => manager.move({ window: request.window, to: request.to }),
  log: (manager, request) => manager.log({ limit: request.limit }),
  ping: () => ({ pong: true }),
})

export const handle_control_request = async (manager, request) => {
  const id = is_object(request) ? request.id ?? null : null
  if (!is_object(request)) return { id, ok: false, error: 'control request must be an object', errors: ['control request must be an object'] }
  if (typeof request.op !== 'string' || request.op === '') {
    return { id, ok: false, error: 'control op is required', errors: ['control op is required'] }
  }
  const action = CONTROL_OPS[request.op]
  if (action === undefined) return { id, ok: false, error: `unknown control op ${request.op}`, errors: [`unknown control op ${request.op}`] }
  if (manager === null || manager === undefined) return { id, ok: false, error: 'mesh manager is unavailable', errors: ['mesh manager is unavailable'] }
  const result = await Promise.resolve().then(() => action(manager, request)).catch(the_error)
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

const write_all = async (ops, fd, bytes, timeout_ms = CONTROL_TIMEOUT_MS) => {
  const deadline = Date.now() + timeout_ms
  let offset = 0
  while (offset < bytes.length) {
    if (Date.now() > deadline) return new Error('mesh control: write timed out')
    const written = await ops.send(fd, bytes.subarray(offset)).catch(the_error)
    if (written instanceof Error) return written
    if (written === null) {
      await wait_fd(ops, fd, POLL_WRITE, CONTROL_WAIT_MS)
      continue
    }
    if (!Number.isInteger(written) || written <= 0) return new Error('mesh control: write made no progress')
    offset += Math.min(written, bytes.length - offset)
  }
  return null
}

const wait_fd = async (ops, fd, events, timeout_ms) => {
  if (typeof ops.wait !== 'function') return sleep_ms(timeout_ms)
  const revents = await ops.wait(fd, events, 0).catch(the_error)
  if (revents instanceof Error) return 0
  if (revents === 0) await sleep_ms(timeout_ms)
  return revents
}

const close_client = async (state, client) => {
  if (client.closed) return
  client.closed = true
  state.clients.delete(client.fd)
  await state.ops.close(client.fd).catch(the_noop)
}

const respond = async (state, client, response) => {
  const text = encode_control_response(response)
  const bytes = new TextEncoder().encode(text)
  const error = await write_all(state.ops, client.fd, bytes)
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
  const result = await Promise.resolve().then(() => state.handler(parsed.request)).catch(the_error)
  const response = result instanceof Error ? { id: parsed.request.id ?? null, ok: false, error: result.message, errors: [result.message] } : result
  const with_id = is_object(response) && response.id === undefined ? { id: parsed.request.id ?? null, ...response } : response
  await respond(state, client, with_id)
}

const handle_client = async (state, client) => {
  while (state.active && !client.closed) {
    const chunk = await state.ops.recv(client.fd, 65536).catch(the_error)
    if (chunk instanceof Error) break
    if (chunk === null) {
      await wait_fd(state.ops, client.fd, POLL_READ, CONTROL_WAIT_MS)
      continue
    }
    if (chunk.length === 0) break
    client.pending = concat_bytes(client.pending, chunk)
    const overflowed = await drain_lines(state, client)
    if (overflowed) break
  }
  await close_client(state, client)
}

const drain_lines = async (state, client) => {
  for (;;) {
    const split = take_line(client.pending)
    if (split === null) break
    client.pending = split.rest
    if (split.line.length > CONTROL_MAX_LINE_BYTES) {
      await respond(state, client, { id: null, ok: false, error: `control line exceeds ${CONTROL_MAX_LINE_BYTES} bytes`, errors: ['control line exceeds limit'] })
      return true
    }
    await process_line(state, client, split.line)
    if (client.closed) return true
  }
  if (client.pending.length > CONTROL_MAX_LINE_BYTES) {
    await respond(state, client, { id: null, ok: false, error: `control line exceeds ${CONTROL_MAX_LINE_BYTES} bytes`, errors: ['control line exceeds limit'] })
    return true
  }
  return false
}

const accept_one = async (state) => {
  const accepted = await state.ops.accept(state.fd).catch(the_error)
  if (accepted instanceof Error) return accepted
  if (accepted === null) return null
  const client = { fd: accepted, pending: new Uint8Array(0), closed: false }
  state.clients.set(accepted, client)
  handle_client(state, client)
    .catch(() => close_client(state, client))
  return accepted
}

const accept_loop = async (state) => {
  while (state.active) {
    const accepted = await accept_one(state)
    if (accepted instanceof Error) {
      if (state.active) state.emit_error(accepted)
      return
    }
    if (accepted === null) await wait_fd(state.ops, state.fd, POLL_READ, CONTROL_WAIT_MS)
  }
}

const ensure_socket_dir = async (path) => {
  const dir = dirname_of(path)
  if (dir !== '' && dir !== '/') {
    await mkdir(dir).catch(the_noop)
    await chmod(dir, 0o700).catch(the_noop)
  }
}

const make_handler = (options) => {
  if (typeof options.handler === 'function') return options.handler
  return (request) => handle_control_request(options.manager, request)
}

const bind_control = async (ops, options) => {
  if (Number.isInteger(options.fd) && options.fd >= 0) {
    if (typeof ops.set_nonblock === 'function') await Promise.resolve(ops.set_nonblock(options.fd)).catch(the_noop)
    if (typeof options.path === 'string' && options.path !== '') await chmod(options.path, 0o600).catch(the_noop)
    return { ok: true, fd: options.fd, standalone: false }
  }
  if (typeof options.path !== 'string' || options.path === '') return new Error('mesh control: socket path is required')
  await ensure_socket_dir(options.path)
  await remove(options.path).catch(the_noop)
  const bound = await Promise.resolve().then(() => ops.listen_unix({ path: options.path, mode: 0o600, backlog: options.backlog ?? 16 })).catch(the_error)
  if (bound instanceof Error) return bound
  if (!Number.isInteger(bound?.fd) || bound.fd < 0) return new Error('mesh control: listen_unix did not return a socket')
  await chmod(options.path, 0o600).catch(the_noop)
  return { ok: true, fd: bound.fd, standalone: true }
}

const close_server = async (server) => {
  if (server.state.closed) return
  server.state.closed = true
  server.state.active = false
  await Promise.race([server.state.loop_done, sleep_ms(CONTROL_WAIT_MS * 4 + 50)])
  await Promise.all([...server.state.clients.values()].map((client) => close_client(server.state, client)))
  await server.state.ops.close(server.state.fd).catch(the_noop)
  if (server.state.standalone && server.path !== null) await remove(server.path).catch(the_noop)
}

export const create_control_server = async (options = {}) => {
  const ops = await load_socket_ops(options)
  if (ops instanceof Error) return ops
  if (!Number.isInteger(options.fd) && (typeof options.path !== 'string' || options.path === '')) {
    return new Error('mesh control: path or inherited fd is required')
  }
  const bound = await bind_control(ops, options)
  if (bound instanceof Error) return bound
  const state = {
    ops,
    fd: bound.fd,
    path: typeof options.path === 'string' ? options.path : null,
    standalone: bound.standalone,
    active: true,
    closed: false,
    clients: new Map(),
    handler: make_handler(options),
    errors: new Set(),
    loop_done: null,
  }
  state.emit_error = (error) => {
    for (const handler of [...state.errors]) handler(error)
  }
  state.loop_done = accept_loop(state).catch((error) => state.emit_error(error instanceof Error ? error : new Error(String(error))))
  const server = {
    fd: bound.fd,
    path: state.path,
    get closed() { return state.closed },
    clients: () => state.clients.size,
    on_error: (handler) => {
      if (typeof handler !== 'function') return the_noop
      state.errors.add(handler)
      return () => state.errors.delete(handler)
    },
    close: () => close_server(server),
  }
  server.state = state
  return server
}

const read_response = async (ops, fd, timeout_ms, max_bytes) => {
  const deadline = Date.now() + timeout_ms
  let buffer = new Uint8Array(0)
  while (Date.now() <= deadline) {
    const chunk = await ops.recv(fd, 65536).catch(the_error)
    if (chunk instanceof Error) return chunk
    if (chunk === null) {
      await wait_fd(ops, fd, POLL_READ, CONTROL_WAIT_MS)
      continue
    }
    if (chunk.length === 0) return new Error('mesh control: socket closed before response')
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

export const control_request = async (options = {}) => {
  if (!is_object(options.request)) return new Error('mesh control: request must be an object')
  if (typeof options.path !== 'string' || options.path === '') return new Error('mesh control: socket path is required')
  const ops = await load_socket_ops(options)
  if (ops instanceof Error) return ops
  const timeout_ms = Number.isInteger(options.timeout_ms) && options.timeout_ms > 0 ? options.timeout_ms : CONTROL_TIMEOUT_MS
  const fd = await Promise.resolve().then(() => ops.connect_unix({ path: options.path, timeout_ms })).catch(the_error)
  if (fd instanceof Error) return fd
  if (!Number.isInteger(fd) || fd < 0) return new Error('mesh control: connect failed')
  const line = new TextEncoder().encode(`${JSON.stringify(options.request)}\n`)
  const written = await write_all(ops, fd, line, timeout_ms)
  if (written instanceof Error) {
    await ops.close(fd).catch(the_noop)
    return written
  }
  const max_bytes = options.max_response_bytes ?? CONTROL_MAX_RESPONSE_BYTES
  const response = await read_response(ops, fd, timeout_ms, max_bytes)
  await ops.close(fd).catch(the_noop)
  return response
}
