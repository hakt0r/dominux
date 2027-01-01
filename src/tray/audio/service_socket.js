import { unix } from 'rt:net'
import { noop, the_error } from '../../async.js'
import { text_of } from '../value.js'
const CHUNK_BYTES = 8192
const SOCK_POLL_MS = 10
const SEND_TIMEOUT_MS = 5000
const DEFAULT_TIMEOUT_MS = 5000
const encoder = new TextEncoder()
const is_timeout = (error) =>
  error?.name === 'TimeoutError' || error?.name === 'TimedOut' || error?.code === 'ETIMEDOUT'
const is_abort = (error) => error?.name === 'AbortError' || error?.code === 'ABORT_ERR'
const timeout_error = () => {
  const error = new Error('audio: control request timed out')
  error.name = 'TimeoutError'
  error.code = 'ETIMEDOUT'
  return error
}
const normalize_error = (error) => {
  if (error instanceof Error) {
    const code = typeof error.code === 'string' ? error.code : ''
    if (code === '' || error.message.includes(code)) return error
    const wrapped = new Error(`${error.message} (${code})`)
    wrapped.name = error.name
    wrapped.code = error.code
    return wrapped
  }
  const message = typeof error?.message === 'string' ? error.message : String(error ?? 'unknown error')
  const wrapped = new Error(message)
  if (typeof error?.name === 'string') wrapped.name = error.name
  if (error?.code !== undefined) wrapped.code = error.code
  return wrapped
}
const transport_error = (message) => Object.assign(new Error(message), { transport: true })
const control_error = (text) =>
  Object.assign(new Error(text_of(text) || 'audio: control request failed'), { transport: false })
const transport_text = (error) => {
  if (is_timeout(error)) return 'audio: control request timed out'
  if (is_abort(error)) return 'audio: control connection closed'
  return normalize_error(error).message || 'audio: control connection failed'
}
const bytes_of = (data) => {
  if (data === null || data === undefined) return new Uint8Array(0)
  if (typeof data.retain === 'function') return data.retain()
  if (data instanceof Uint8Array) return data.slice()
  return new Uint8Array(data)
}
const close_fds = (connection, fds) => {
  if (typeof connection.closeFd !== 'function') return
  for (const fd of Array.isArray(fds) ? fds : []) {
    if (!Number.isInteger(fd) || fd < 0) continue
    Promise.resolve().then(() => connection.closeFd(fd)).catch(noop)
  }
}
const legacy_connection = (made) => ({
  send: (bytes) => Promise.resolve().then(() => made.send(bytes)),
  recv: async (timeout) => {
    if (typeof made.poll === 'function') {
      const ready = await Promise.resolve().then(() =>
        made.poll(Math.max(0, Math.min(timeout, SOCK_POLL_MS)))
      ).catch(the_error)
      if (ready instanceof Error) throw ready
      if (ready !== true) throw timeout_error()
    }
    const chunk = await Promise.resolve().then(() => made.recv(CHUNK_BYTES)).catch(the_error)
    if (chunk instanceof Error) throw chunk
    if (chunk === null || chunk === undefined) throw timeout_error()
    if (chunk.eof === true) return null
    return { data: chunk.bytes ?? new Uint8Array(0), fds: [] }
  },
  close: () => Promise.resolve().then(() => made.close()),
  closeFd: null,
})
const socket_connection = (sock, options) => {
  const send_timeout_ms = options.send_timeout_ms ?? SEND_TIMEOUT_MS
  return {
    send: (bytes) => Promise.resolve().then(() => sock.sendmsg(bytes, [], { timeout: send_timeout_ms })),
    recv: (timeout) => Promise.resolve().then(() => sock.recvmsg({ timeout })),
    close: () => Promise.resolve().then(() => sock.close()),
    closeFd: typeof sock.closeFd === 'function' ? (fd) => sock.closeFd(fd) : null,
  }
}
const to_connection = (made, options) => {
  if (made instanceof Error) return made
  if (made === null || made === undefined) return transport_error('audio: control connection failed')
  if (typeof made.sendmsg === 'function' && typeof made.recvmsg === 'function') {
    return socket_connection(made, options)
  }
  if (typeof made.send === 'function' && typeof made.recv === 'function') return legacy_connection(made)
  return transport_error('audio: control connection failed')
}
const open_control_connection = async (path, options = {}) => {
  const adapter = options.unix ?? unix
  const connect = typeof options.connect_socket === 'function' ? options.connect_socket : adapter.connect.bind(adapter)
  const sock = await Promise.resolve().then(() => connect({ path })).catch(the_error)
  return sock instanceof Error ? sock : sock ?? transport_error('audio: control connection failed')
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
const create_lane = () => ({
  connection: null,
  buffer: '',
  decoder: new TextDecoder(),
  opening: null,
  draining: false,
  inflight: false,
  queue: [],
})
export const create_control_client = (options = {}) => {
  const path = text_of(options.path)
  const timeout_ms = Number.isFinite(options.timeout_ms) ? options.timeout_ms : DEFAULT_TIMEOUT_MS
  const connect = options.connect ?? ((target) => open_control_connection(target, options))
  const on_push = typeof options.on_push === 'function' ? options.on_push : noop
  const lanes = { normal: create_lane(), action: create_lane() }
  const normal_queue = []
  const high_queue = []
  let pending_snapshot = null
  const lane_of = (name) => lanes[name === 'action' ? 'action' : 'normal']
  const connected = (name = 'normal') => lane_of(name).connection !== null
  const open_lane = async (name) => {
    const lane = lane_of(name)
    if (lane.connection !== null) return null
    if (lane.opening !== null) return lane.opening
    if (path === '') return transport_error('audio: control socket path is not configured')
    const task = Promise.resolve().then(() => connect(path)).catch(the_error).then((made) => {
      if (made instanceof Error) return made.transport === true ? made : transport_error(transport_text(made))
      const connection = to_connection(made, options)
      if (connection instanceof Error) {
        return connection.transport === true ? connection : transport_error(connection.message)
      }
      lane.connection = connection
      lane.buffer = ''
      lane.decoder = new TextDecoder()
      return null
    })
    lane.opening = task
    const result = await task
    if (lane.opening === task) lane.opening = null
    return result
  }
  const close_lane = async (name) => {
    const lane = lane_of(name)
    const current = lane.connection
    lane.connection = null
    lane.buffer = ''
    lane.decoder = new TextDecoder()
    lane.opening = null
    if (current === null) return null
    const result = await Promise.resolve().then(() => current.close()).catch(the_error)
    return result instanceof Error ? result : null
  }
  const close = async (name) => {
    if (name === 'normal' || name === 'action') return close_lane(name)
    const results = await Promise.all([close_lane('normal'), close_lane('action')])
    const failure = results.find((value) => value instanceof Error) ?? null
    return failure
  }
  const read_line = async (lane, timeout) => {
    const deadline = Date.now() + timeout
    for (;;) {
      const index = lane.buffer.indexOf('\n')
      if (index >= 0) {
        const line = lane.buffer.slice(0, index).replace(/\r$/, '')
        lane.buffer = lane.buffer.slice(index + 1)
        return line
      }
      if (lane.connection === null) return transport_error('audio: control connection closed')
      const left = deadline - Date.now()
      if (left <= 0) return transport_error('audio: control request timed out')
      const chunk = await Promise.resolve().then(() =>
        lane.connection.recv(Math.max(1, Math.ceil(left)))
      ).catch(the_error)
      if (chunk instanceof Error) {
        if (is_timeout(chunk)) return transport_error('audio: control request timed out')
        if (is_abort(chunk)) return transport_error('audio: control connection closed')
        return transport_error(transport_text(chunk))
      }
      if (chunk === null || chunk === undefined || chunk.eof === true) {
        return transport_error('audio: control connection closed')
      }
      close_fds(lane.connection, chunk.fds)
      const bytes = bytes_of(chunk.data ?? chunk.bytes ?? chunk)
      if (bytes.length === 0) {
        if (!Array.isArray(chunk.fds) || chunk.fds.length === 0) {
          return transport_error('audio: control connection closed')
        }
        continue
      }
      lane.buffer += lane.decoder.decode(bytes, { stream: true })
    }
  }
  const read_message = async (lane, deadline) => {
    for (;;) {
      const line = await read_line(lane, Math.max(0, deadline - Date.now()))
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
  const write_bytes = async (lane, bytes) => {
    if (lane.connection === null) return transport_error('audio: control connection closed')
    let offset = 0
    while (offset < bytes.length) {
      const sent = await Promise.resolve().then(() => lane.connection.send(bytes.subarray(offset)))
        .catch(the_error)
      if (sent instanceof Error) {
        if (is_timeout(sent)) return transport_error('audio: control request timed out')
        if (is_abort(sent)) return transport_error('audio: control connection closed')
        return transport_error(transport_text(sent))
      }
      if (!(Number(sent) > 0)) return transport_error('audio: control connection closed')
      offset += Number(sent)
    }
    return null
  }
  const send_request = async (lane, op, params, timeout) => {
    const opened = await open_lane(lane === lanes.action ? 'action' : 'normal')
    if (opened instanceof Error) return opened
    const written = await write_bytes(
      lane,
      encoder.encode(`${JSON.stringify({ op: text_of(op), ...(params ?? {}) })}\n`),
    )
    if (written instanceof Error) return written
    const parsed = await read_message(lane, Date.now() + timeout)
    if (parsed instanceof Error) return parsed
    if (parsed.ok === false) return control_error(error_text_of(parsed.error))
    if (
      parsed.ok !== true && parsed.state === undefined && parsed.levels === undefined && parsed.devices === undefined
    ) {
      return control_error('audio: invalid control response')
    }
    return parsed
  }
  // A high-priority action normally stays on the normal connection when it is
  // idle (preserving request ordering with queued snapshots). As soon as a
  // normal request is in flight, or an action lane already exists, actions get
  // their own connection so a slow snapshot can never delay or fail a mute.
  const route_high = () => {
    const action = lanes.action
    const normal = lanes.normal
    if (action.connection !== null || action.opening !== null || action.draining || action.queue.length > 0) {
      return 'action'
    }
    return normal.inflight === true ? 'action' : 'normal'
  }
  const lane_for = (request_options = {}) => {
    if (request_options.lane === 'action' || request_options.lane === 'normal') return request_options.lane
    return request_options.priority === 'high' ? route_high() : 'normal'
  }
  const drain_lane = (name) => {
    const lane = lane_of(name)
    if (lane.draining) return
    lane.draining = true
    Promise.resolve().then(async () => {
      try {
        for (;;) {
          const item = name === 'action'
            ? lane.queue.shift()
            : (high_queue.length > 0 ? high_queue.shift() : normal_queue.shift())
          if (item === undefined) break
          lane.inflight = true
          let result
          try {
            result = await send_request(lane, item.op, item.params, item.timeout)
          } catch (error) {
            result = the_error(error)
          } finally {
            lane.inflight = false
          }
          item.resolve(result)
        }
      } finally {
        lane.draining = false
        lane.inflight = false
        const more = name === 'action'
          ? lane.queue.length > 0
          : high_queue.length > 0 || normal_queue.length > 0
        if (more) drain_lane(name)
      }
    }).catch(noop)
  }
  const request = (op, params = {}, request_options = {}) => {
    const timeout = Number.isFinite(request_options.timeout_ms) ? request_options.timeout_ms : timeout_ms
    const high = request_options.priority === 'high'
    const coalesce = request_options.coalesce === true ||
      (text_of(op) === 'snapshot' && request_options.coalesce !== false)
    if (coalesce && pending_snapshot !== null) return pending_snapshot
    const target = lane_for(request_options)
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
    if (target === 'action') lanes.action.queue.push(item)
    else if (high) high_queue.push(item)
    else normal_queue.push(item)
    drain_lane(target)
    return task
  }
  return { path, connected, lane_for, open: (name) => open_lane(name), request, close }
}
