import { attempt, noop } from '../async.js'
import { failure, handle_control_op } from './control_ops.js'
import { parse_json } from './errors.js'
import { delay } from './time.js'
const encoder = new TextEncoder()
const decoder = new TextDecoder()
const SOCK_POLL_MS = 10
export const handle_control = async (service, request) => {
  if (request === null || typeof request !== 'object' || Array.isArray(request)) {
    return failure('audio: control request must be an object')
  }
  return handle_control_op(service, request, request.op ?? request.command)
}
const parse_control_line = (line) => {
  if (typeof line !== 'string') return new Error('audio: control line must be a string')
  const text = line.trim()
  if (text === '') return new Error('audio: empty control line')
  const parsed = parse_json(text)
  if (parsed instanceof Error) return new Error(`audio: invalid control JSON: ${parsed.message}`)
  return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
    ? parsed
    : new Error('audio: control request must be an object')
}
export const handle_control_line = async (service, line) => {
  const parsed = parse_control_line(line)
  if (parsed instanceof Error) return JSON.stringify({ ok: false, error: parsed.message })
  return JSON.stringify(await handle_control(service, parsed))
}
export const control_socket_path = (runtime) => {
  if (typeof runtime !== 'string' || runtime === '') return new Error('audio: runtime directory is required')
  const root = runtime.replace(/\/+$/, '')
  return root === '' ? '/audio/control' : `${root}/audio/control`
}
const parse_response_line = (line) => {
  const parsed = parse_json(line)
  return parsed instanceof Error ? new Error(`audio: invalid control response JSON: ${parsed.message}`) : parsed
}
const read_response_line = async (buffer, fd, poll_ready, recv_chunk, remaining_ms) => {
  const deadline = Date.now() + remaining_ms
  for (;;) {
    const cut = buffer.text.indexOf('\n')
    if (cut >= 0) {
      const line = buffer.text.slice(0, cut).replace(/\r$/, '')
      buffer.text = buffer.text.slice(cut + 1)
      return parse_response_line(line)
    }
    const left = deadline - Date.now()
    if (left <= 0) return new Error('audio: control request timed out')
    const ready = await attempt(() => poll_ready(fd, Math.min(left, SOCK_POLL_MS)))
    if (ready instanceof Error) return ready
    if (ready !== true) {
      await delay(1)
      continue
    }
    const chunk = await attempt(() => recv_chunk(fd, 8192))
    if (chunk instanceof Error) return chunk
    if (chunk === null) continue
    if (chunk.eof) return new Error('audio: control connection closed')
    buffer.text += decoder.decode(chunk.bytes, { stream: true })
  }
}
export const create_control_client = async (options = {}) => {
  const path = options.path
  if (typeof path !== 'string' || path === '') return new Error('audio: control socket path is required')
  const sock = options.sock ?? await attempt(() => import('../backend/sock.js'))
  if (sock instanceof Error) return sock
  const sock_options = options.sock_options ?? {}
  const timeout_ms = Number.isInteger(options.timeout_ms) ? options.timeout_ms : 30000
  const connect = options.connect_unix ?? ((target) => sock.connect_unix(target, sock_options))
  const fd = await attempt(() => connect(path))
  if (fd instanceof Error) return fd
  const close_fd = options.close ?? ((value) => sock.close(value, sock_options))
  const send_bytes = options.send ?? ((value, bytes) => sock.send_all(value, bytes, { ...sock_options, timeout_ms }))
  const recv_chunk = options.recv ?? ((value, max) => sock.recv_chunk(value, max, sock_options))
  const poll_ready = options.poll ?? ((value, ms) => sock.poll_ready(value, sock.POLLIN, ms, sock_options))
  const buffer = { text: '' }
  let closed = false
  let chain = Promise.resolve()
  const send_request = async (input, request_options = {}) => {
    if (closed) return new Error('audio: control client is closed')
    const request = typeof input === 'string' ? { op: input } : (input ?? {})
    const sent = await attempt(() => send_bytes(fd, encoder.encode(`${JSON.stringify(request)}\n`)))
    if (sent instanceof Error) return sent
    return read_response_line(buffer, fd, poll_ready, recv_chunk, request_options.timeout_ms ?? timeout_ms)
  }
  const request = (input, request_options = {}) => {
    const task = chain.then(() => send_request(input, request_options))
    chain = task.then(noop, noop)
    return task
  }
  const close = async () => {
    if (closed) return null
    closed = true
    await chain
    await attempt(() => close_fd(fd))
    return null
  }
  const op = (name, request_options) => request({ op: name }, request_options)
  return {
    path,
    fd,
    request,
    close,
    snapshot: (o) => op('snapshot', o),
    levels: (o) => op('levels', o),
    devices: (o) => op('devices', o),
    status: (o) => op('status', o),
    set_default: (name, source = false, o) => request({ op: 'set_default', name, source: source === true }, o),
  }
}
export const request_control = async (path, request, options = {}) => {
  const client = await create_control_client({ ...options, path })
  if (client instanceof Error) return client
  const response = await client.request(request, options)
  await client.close()
  return response
}
