import { parse_message } from '../dbus/message.js'
import { validate_body_fds } from '../dbus/codec.js'
import { handle_driver } from './driver.js'
import { dispatch_message } from './route.js'
import { DRIVER_INTERFACE, DRIVER_NAME, ERROR_NAMES } from './errors.js'
import { close_fd_list, create_fd_batch, release_fd_batch, retain_fd_batch } from './fds.js'
import { attempt } from '../async.js'
const NO_REPLY_EXPECTED = 1
const EMPTY = new Uint8Array(0)
const READ_EVENTS = 1 | 8 | 16 | 0x2000
const WRITE_EVENTS = 4 | 8 | 16 | 0x2000
const is_hello = (message) =>
  message.type === 'method_call' && message.fields.destination === DRIVER_NAME && message.fields.member === 'Hello' &&
  (message.fields.interface === undefined || message.fields.interface === DRIVER_INTERFACE)
const as_fds = (value) => (Array.isArray(value) ? value : [])
const normalize_chunk = (chunk) => {
  if (chunk instanceof Uint8Array) return { bytes: chunk, fds: [] }
  if (chunk !== null && typeof chunk === 'object' && chunk.bytes instanceof Uint8Array) {
    return { bytes: chunk.bytes, fds: as_fds(chunk.fds) }
  }
  if (chunk !== null && typeof chunk === 'object' && chunk.eof === true) return { eof: true, bytes: EMPTY, fds: [] }
  return null
}
const reject_fds = (server, conn, fds, reason) => {
  close_fd_list(fds, server.close_fd)
  server.disconnect(conn, reason)
}
const valid_fds = (fds, limit) => fds.length <= limit && fds.every((fd) => Number.isInteger(fd) && fd >= 0)
const drop_received_fds = (server, conn) => {
  if (!Array.isArray(conn.received_fds) || conn.received_fds.length === 0) return
  close_fd_list(conn.received_fds, server.close_fd)
  conn.received_fds = []
}
const take_message_fds = (server, conn, message) => {
  const expected = message.fields.unixFds ?? 0
  if (!Number.isInteger(expected) || expected < 0 || expected > server.max_unix_fds) {
    server.disconnect(conn, 'fd_limit')
    return null
  }
  if (expected === 0) return []
  if (conn.received_fds.length < expected) {
    server.disconnect(conn, 'fd_mismatch')
    return null
  }
  const fds = conn.received_fds.splice(0, expected)
  if (validate_body_fds(message.signature, message.body, expected) instanceof Error) {
    reject_fds(server, conn, fds, 'fd_index')
    return null
  }
  return fds
}
const handle_frame = (server, conn, frame, message, batch) => {
  if (conn.monitor) {
    server.disconnect(conn, 'monitor_send')
    return 0
  }
  if (conn.hello_done) return dispatch_message(server, conn, frame, message, batch)
  if (is_hello(message)) return handle_driver(server, conn, message)
  if (message.type === 'method_call' && (message.flags & NO_REPLY_EXPECTED) === 0) {
    server.error(
      conn,
      message,
      ERROR_NAMES.AccessDenied,
      'Client tried to send a message other than Hello without being registered',
    )
  }
  server.defer_close(conn, 'not_registered')
  return 0
}
const dispatch_frame = (server, conn, frame) => {
  const message = parse_message(frame, { max_length: server.max_message_length })
  if (message instanceof Error) {
    server.disconnect(conn, 'malformed_message')
    return
  }
  const fds = take_message_fds(server, conn, message)
  if (fds === null) return
  const batch = fds.length > 0 ? retain_fd_batch(create_fd_batch(fds, server.close_fd)) : null
  server.stats.messages += 1
  try {
    handle_frame(server, conn, frame, message, batch)
  } finally {
    if (batch !== null) release_fd_batch(batch)
  }
}
const feed_binary = (server, conn, bytes, incoming_fds = []) => {
  if (incoming_fds.length > 0) conn.received_fds.push(...incoming_fds)
  const result = conn.framer.push(bytes)
  for (const frame of result.frames) {
    if (conn.closed || conn.closing) break
    dispatch_frame(server, conn, frame)
  }
  if (result.error !== null) {
    server.disconnect(conn, 'framing_error')
    return
  }
  if (conn.closed || conn.closing) {
    drop_received_fds(server, conn)
    return
  }
  if (conn.framer.pending === 0 && conn.received_fds.length > 0) {
    drop_received_fds(server, conn)
    server.disconnect(conn, 'stray_fds')
  }
}
const feed_auth = (server, conn, bytes, fds = []) => {
  if (fds.length > 0) {
    reject_fds(server, conn, fds, 'auth_fds')
    return
  }
  const result = conn.feed_auth(bytes)
  if (result.output.length > 0 && !conn.enqueue(result.output)) {
    server.disconnect(conn, 'queue_overflow')
    return
  }
  if (result.error !== null || result.state === 'failed') {
    server.defer_close(conn, 'auth_failed')
    return
  }
  if (!result.authenticated) return
  conn.authenticated = true
  conn.phase = 'open'
  conn.unix_fd = result.unix_fd
  conn.auth_guid = result.guid
  if (result.trailing.length > 0) feed_binary(server, conn, result.trailing)
}
const ready_events = (ready, fd) => (ready instanceof Map ? (ready.get(fd) ?? 0) : 0)
const transport_ready = async (transport, ready) => {
  const fd = transport?.fd
  if (ready !== null && Number.isInteger(fd)) {
    if (!ready.has(fd)) return false
    const events = ready_events(ready, fd)
    if (typeof transport.set_ready === 'function') transport.set_ready(events)
    return (events & READ_EVENTS) !== 0
  }
  if (typeof transport.poll === 'function') return await attempt(() => transport.poll())
  return true
}
const drain_connection = async (server, conn, ready = null) => {
  if (conn.closed || conn.closing) return 0
  if (!conn.authenticated && server.now() >= conn.auth_deadline) {
    server.defer_close(conn, 'auth_timeout')
    return 0
  }
  if (conn.transport.closed === true) {
    server.disconnect(conn, 'eof')
    return 0
  }
  const ready_now = await transport_ready(conn.transport, ready)
  if (ready_now instanceof Error) {
    server.disconnect(conn, 'poll_error')
    return 0
  }
  if (!ready_now) return 0
  let chunks = 0
  for (;;) {
    if (conn.closed || conn.closing) break
    const chunk = await attempt(() => conn.transport.read())
    if (chunk instanceof Error) {
      server.disconnect(conn, 'read_error')
      break
    }
    if (chunk === null || chunk === undefined) {
      server.disconnect(conn, 'eof')
      break
    }
    const normalized = normalize_chunk(chunk)
    if (normalized === null) {
      server.disconnect(conn, 'read_invalid')
      break
    }
    if (normalized.eof === true) {
      server.disconnect(conn, 'eof')
      break
    }
    const fds = normalized.fds
    if (!valid_fds(fds, server.max_unix_fds)) {
      reject_fds(server, conn, fds, 'fd_limit')
      break
    }
    if (normalized.bytes.length === 0) {
      if (fds.length > 0) reject_fds(server, conn, fds, 'stray_fds')
      break
    }
    chunks += 1
    if (conn.authenticated) feed_binary(server, conn, normalized.bytes, fds)
    else feed_auth(server, conn, normalized.bytes, fds)
  }
  return chunks
}
export const drain_connections = async (server, ready = null) => {
  let count = 0
  for (const conn of [...server.connections.values()]) count += await drain_connection(server, conn, ready)
  return count
}
const flush_connection = async (server, conn, ready = null) => {
  if (conn.closed) return
  if (conn.pending_bytes > 0) {
    const fd = conn.transport?.fd
    if (ready instanceof Map && conn.needs_flush !== true && Number.isInteger(fd) && ready.has(fd)) {
      const events = ready_events(ready, fd)
      if ((events & WRITE_EVENTS) === 0) return
    }
    conn.needs_flush = false
    const result = await conn.flush()
    if (result instanceof Error) {
      server.disconnect(conn, 'write_error')
      return
    }
  } else {
    conn.needs_flush = false
  }
  if (conn.close_reason !== null && conn.pending_bytes === 0) server.disconnect(conn, conn.close_reason)
}
export const flush_connections = async (server, ready = null) => {
  for (const conn of [...server.connections.values()]) await flush_connection(server, conn, ready)
}
