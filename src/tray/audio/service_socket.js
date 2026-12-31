import { noop, the_error } from '../../async.js'
import * as sock from '../../backend/sock.js'
import { text_of } from '../value.js'
import { sleep } from '../sleep.js'
const CHUNK_BYTES = 8192
const POLL_STEP_MS = 10
const SEND_TIMEOUT_MS = 5000
const DEFAULT_TIMEOUT_MS = 5000
const WAIT_MS = 1
const encoder = new TextEncoder()
const transport_error = (message) => Object.assign(new Error(message), { transport: true })
const control_error = (text) =>
  Object.assign(new Error(text_of(text) || 'audio: control request failed'), { transport: false })
const open_control_connection = async (path, options = {}) => {
  const fd = await sock.connect_unix(path).catch(the_error)
  if (fd instanceof Error) return fd
  const nonblock = await sock.set_nonblock(fd).catch(the_error)
  if (nonblock instanceof Error) {
    await sock.close(fd).catch(noop)
    return nonblock
  }
  return {
    send: (bytes) => sock.send_all(fd, bytes, { timeout_ms: options.send_timeout_ms ?? SEND_TIMEOUT_MS }),
    recv: (max) => sock.recv_chunk(fd, max),
    poll: (timeout_ms) => sock.poll_ready(fd, sock.POLLIN, timeout_ms),
    close: () => sock.close(fd),
  }
}
const parse_line = (line) => {
  try {
    const parsed = JSON.parse(line)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed
      : new Error('audio: control response must be an object')
  } catch (error) {
    return new Error(`audio: invalid control JSON: ${error.message}`)
  }
}
const is_push = (message) =>
  message.ok === undefined && (
    message.type === 'snapshot' || message.event === 'snapshot' || message.snapshot !== undefined ||
    message.nodes !== undefined || message.sink !== undefined
  )
const error_text_of = (value) =>
  typeof value === 'string'
    ? value
    : value !== null && value !== undefined && typeof value === 'object'
    ? text_of(value.message ?? value.code ?? '')
    : ''
export const create_control_client = (options = {}) => {
  const path = text_of(options.path)
  const timeout_ms = Number.isFinite(options.timeout_ms) ? options.timeout_ms : DEFAULT_TIMEOUT_MS
  const connect = options.connect ?? ((target) => open_control_connection(target, options))
  const on_push = typeof options.on_push === 'function' ? options.on_push : noop
  const decoder = new TextDecoder()
  let connection = null
  let buffer = ''
  let draining = false
  const high_queue = []
  const normal_queue = []
  let pending_snapshot = null
  const connected = () => connection !== null
  const open = async () => {
    if (connection !== null) return null
    if (path === '') return transport_error('audio: control socket path is not configured')
    const made = await Promise.resolve().then(() => connect(path)).catch(the_error)
    if (made instanceof Error) return made.transport === true ? made : transport_error(made.message)
    if (made === null || made === undefined) return transport_error('audio: control connection failed')
    connection = made
    buffer = ''
    return null
  }
  const close = async () => {
    const current = connection
    connection = null
    buffer = ''
    if (current === null) return null
    const result = await Promise.resolve().then(() => current.close()).catch(the_error)
    return result instanceof Error ? result : null
  }
  const read_line = async (timeout) => {
    const deadline = Date.now() + timeout
    for (;;) {
      const index = buffer.indexOf('\n')
      if (index >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, '')
        buffer = buffer.slice(index + 1)
        return line
      }
      if (connection === null) return transport_error('audio: control connection closed')
      const left = deadline - Date.now()
      if (left <= 0) return transport_error('audio: control request timed out')
      const ready = await Promise.resolve().then(() => connection.poll(Math.min(left, POLL_STEP_MS))).catch(the_error)
      if (ready instanceof Error) return transport_error(ready.message)
      if (ready !== true) {
        await sleep(WAIT_MS)
        continue
      }
      const chunk = await Promise.resolve().then(() => connection.recv(CHUNK_BYTES)).catch(the_error)
      if (chunk instanceof Error) return transport_error(chunk.message)
      if (chunk === null) continue
      if (chunk.eof === true) return transport_error('audio: control connection closed')
      buffer += decoder.decode(chunk.bytes, { stream: true })
    }
  }
  const read_message = async (deadline) => {
    for (;;) {
      const line = await read_line(Math.max(0, deadline - Date.now()))
      if (line instanceof Error) return line
      const parsed = parse_line(line)
      if (parsed instanceof Error) return transport_error(parsed.message)
      if (is_push(parsed)) {
        on_push(parsed)
        continue
      }
      return parsed
    }
  }
  const write_bytes = async (bytes) => {
    if (connection === null) return transport_error('audio: control connection closed')
    let offset = 0
    while (offset < bytes.length) {
      const sent = await Promise.resolve().then(() => connection.send(bytes.subarray(offset))).catch(the_error)
      if (sent instanceof Error) return transport_error(sent.message)
      if (!(Number(sent) > 0)) return transport_error('audio: control connection closed')
      offset += Number(sent)
    }
    return null
  }
  const send_request = async (op, params, timeout) => {
    const opened = await open()
    if (opened instanceof Error) return opened
    const written = await write_bytes(encoder.encode(`${JSON.stringify({ op: text_of(op), ...(params ?? {}) })}\n`))
    if (written instanceof Error) return written
    const parsed = await read_message(Date.now() + timeout)
    if (parsed instanceof Error) return parsed
    if (parsed.ok === false) return control_error(error_text_of(parsed.error))
    if (
      parsed.ok !== true && parsed.state === undefined && parsed.levels === undefined && parsed.devices === undefined
    ) {
      return control_error('audio: invalid control response')
    }
    return parsed
  }
  const drain = () => {
    if (draining) return
    draining = true
    Promise.resolve().then(async () => {
      try {
        while (high_queue.length > 0 || normal_queue.length > 0) {
          const item = high_queue.length > 0 ? high_queue.shift() : normal_queue.shift()
          let result
          try {
            result = await send_request(item.op, item.params, item.timeout)
          } catch (error) {
            result = the_error(error)
          }
          item.resolve(result)
        }
      } finally {
        draining = false
        if (high_queue.length > 0 || normal_queue.length > 0) drain()
      }
    }).catch(noop)
  }
  const request = (op, params = {}, request_options = {}) => {
    const timeout = Number.isFinite(request_options.timeout_ms) ? request_options.timeout_ms : timeout_ms
    const high = request_options.priority === 'high'
    const coalesce = request_options.coalesce === true ||
      (text_of(op) === 'snapshot' && request_options.coalesce !== false)
    if (coalesce && pending_snapshot !== null) return pending_snapshot
    let item = null
    const task = new Promise((resolve) => {
      item = {
        op,
        params,
        timeout,
        resolve: (value) => {
          if (coalesce && pending_snapshot === task) pending_snapshot = null
          resolve(value)
        },
      }
    })
    if (coalesce) pending_snapshot = task
    if (high) high_queue.push(item)
    else normal_queue.push(item)
    drain()
    return task
  }
  return { path, connected, open, request, close }
}
