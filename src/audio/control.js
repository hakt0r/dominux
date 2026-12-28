// control — JSON-lines control surface for the tray/CLI client.

import { handle_control_op, failure_value } from './control_ops.js'

export const handle_control = async (service, request) => {
  if (request === null || typeof request !== 'object' || Array.isArray(request)) {
    return failure_value('audio: control request must be an object')
  }
  const op = request.op ?? request.command
  return handle_control_op(service, request, op)
}

const parse_control_line = (line) => {
  if (typeof line !== 'string') return new Error('audio: control line must be a string')
  const text = line.trim()
  if (text === '') return new Error('audio: empty control line')
  try {
    const parsed = JSON.parse(text)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed
      : new Error('audio: control request must be an object')
  } catch (error) {
    return new Error(`audio: invalid control JSON: ${error.message}`)
  }
}

export const handle_control_line = async (service, line) => {
  const parsed = parse_control_line(line)
  if (parsed instanceof Error) return JSON.stringify({ ok: false, error: parsed.message })
  const response = await handle_control(service, parsed)
  return JSON.stringify(response)
}

export const control_socket_path = (runtime) => {
  if (typeof runtime !== 'string' || runtime === '') return new Error('audio: runtime directory is required')
  const root = runtime.replace(/\/+$/, '')
  return root === '' ? '/audio/control' : `${root}/audio/control`
}

const decoder = new TextDecoder()
const encoder = new TextEncoder()
const noop = () => {}
const SOCK_POLL_MS = 10
const the_error = (error) => error

const read_response_line = async (buffer, fd, poll_ready, recv_chunk, remaining_ms) => {
  const deadline = Date.now() + remaining_ms
  for (;;) {
    const cut = buffer.text.indexOf('\n')
    if (cut >= 0) {
      const line = buffer.text.slice(0, cut).replace(/\r$/, '')
      buffer.text = buffer.text.slice(cut + 1)
      try {
        return JSON.parse(line)
      } catch (error) {
        return new Error(`audio: invalid control response JSON: ${error.message}`)
      }
    }
    const left = deadline - Date.now()
    if (left <= 0) return new Error('audio: control request timed out')
    const ready = await Promise.resolve().then(() => poll_ready(fd, Math.min(left, SOCK_POLL_MS))).catch(the_error)
    if (ready instanceof Error) return ready
    if (ready !== true) {
      await new Promise((resolve) => setTimeout(resolve, 1))
      continue
    }
    const chunk = await Promise.resolve().then(() => recv_chunk(fd, 8192)).catch(the_error)
    if (chunk instanceof Error) return chunk
    if (chunk === null) continue
    if (chunk.eof) return new Error('audio: control connection closed')
    buffer.text += decoder.decode(chunk.bytes, { stream: true })
  }
}

export const create_control_client = async (options = {}) => {
  const path = options.path
  if (typeof path !== 'string' || path === '') return new Error('audio: control socket path is required')
  const sock = options.sock ?? await import('../backend/sock.js').catch(the_error)
  if (sock instanceof Error) return sock
  const sock_options = options.sock_options ?? {}
  const timeout_ms = Number.isInteger(options.timeout_ms) ? options.timeout_ms : 30000
  const connect = options.connect_unix ?? ((target) => sock.connect_unix(target, sock_options))
  const fd = await Promise.resolve().then(() => connect(path)).catch(the_error)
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
    const sent = await Promise.resolve()
      .then(() => send_bytes(fd, encoder.encode(`${JSON.stringify(request)}\n`)))
      .catch(the_error)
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
    await Promise.resolve().then(() => close_fd(fd)).catch(noop)
    return null
  }

  return {
    path,
    fd,
    request,
    close,
    snapshot: (request_options) => request({ op: 'snapshot' }, request_options),
    levels: (request_options) => request({ op: 'levels' }, request_options),
    devices: (request_options) => request({ op: 'devices' }, request_options),
    status: (request_options) => request({ op: 'status' }, request_options),
    set_default: (name, source = false, request_options) =>
      request({ op: 'set_default', name, source: source === true }, request_options),
  }
}

export const open_control_client = create_control_client

export const request_control = async (path, request, options = {}) => {
  const client = await create_control_client({ ...options, path })
  if (client instanceof Error) return client
  const response = await client.request(request, options)
  await client.close()
  return response
}
