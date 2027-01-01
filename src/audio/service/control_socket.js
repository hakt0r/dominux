import { attempt } from '../../async.js'
const ENCODER = new TextEncoder()
const MAX_LINE = 65536, MAX_WRITES_PER_TICK = 8
export const create_control_socket = () => ({ listeners: [], connections: [], next_id: 1 })
export const listen_control = async (service, options = {}) => {
  const path = typeof options.control_path === 'string' && options.control_path !== '' ? options.control_path : null
  const fd = Number.isInteger(options.control_fd) ? options.control_fd : null
  if (path === null && fd === null) return null
  if (typeof service.transport.listen !== 'function') return null
  const id = await attempt(() => service.transport.listen('control', { kind: 'control', path, fd, mode: 0o600 }))
  if (id instanceof Error || id === null || id === undefined) {
    const message = id instanceof Error ? id.message : 'control listener was not created'
    service.degraded = service.degraded === '' ? message : `${service.degraded}; ${message}`
    service.log(`control socket unavailable: ${message}`)
    return null
  }
  service.control_socket.listeners.push({ id, name: 'control', path })
  return id
}
const add_connection = (service, listener, conn) => {
  const record = {
    id: service.control_socket.next_id,
    conn,
    listener: listener.id,
    decoder: new TextDecoder(),
    text: '',
    outbound: new Uint8Array(0),
    pending: [],
    task: null,
    eof: false,
    closing: false,
  }
  service.control_socket.next_id += 1
  service.control_socket.connections.push(record)
  return record
}
const append_bytes = (left, right) => {
  if (left.length === 0) return right
  const merged = new Uint8Array(left.length + right.length)
  merged.set(left, 0)
  merged.set(right, left.length)
  return merged
}
const queue_text = (record, text) => {
  record.outbound = append_bytes(record.outbound, ENCODER.encode(`${text}\n`))
}
const response_text = (value) => {
  if (typeof value === 'string') return value
  return JSON.stringify({ ok: false, error: value instanceof Error ? value.message : 'audio: control failed' })
}
const consume_text = (record, chunk) => {
  record.text += chunk
  for (;;) {
    const cut = record.text.indexOf('\n')
    if (cut < 0) break
    const line = record.text.slice(0, cut).replace(/\r$/, '')
    record.text = record.text.slice(cut + 1)
    record.pending.push(line)
  }
  if (record.text.length > MAX_LINE) {
    record.text = ''
    record.pending.push(new Error('audio: control line too long'))
    record.closing = true
  }
}
// Each connection processes its own lines in order, but one connection's slow
// control op (for example a snapshot waiting on the engine) must not block the
// action connection or the rest of the service loop.
const process_connection = (service, record) => {
  if (record.task !== null && record.task !== undefined) return record.task
  const task = (async () => {
    for (;;) {
      const line = record.pending.shift()
      if (line === undefined) break
      if (line instanceof Error) {
        queue_text(record, response_text(line))
        continue
      }
      const response = await attempt(() => service.control_line(line))
      queue_text(record, response_text(response))
    }
  })()
  const tracked = task.finally(() => {
    if (record.task === tracked) record.task = null
  })
  record.task = tracked
  return tracked
}
const read_connection = async (service, record, counts) => {
  const limit = Math.min(service.limits.read_chunk, service.limits.read_budget)
  for (let index = 0; index < service.limits.reads_per_client; index += 1) {
    const outcome = await attempt(() => service.transport.read(record.conn, limit))
    if (outcome instanceof Error) {
      record.closing = true
      return
    }
    if (outcome === null || outcome === undefined) return
    if (outcome.eof === true) {
      record.eof = true
      return
    }
    const bytes = outcome.bytes instanceof Uint8Array ? outcome.bytes : new Uint8Array(0)
    if (bytes.length === 0) return
    counts.read_bytes += bytes.length
    consume_text(record, record.decoder.decode(bytes, { stream: true }))
    if (record.closing) return
  }
}
const flush_connection = async (service, record, counts) => {
  for (let index = 0; index < MAX_WRITES_PER_TICK && record.outbound.length > 0; index += 1) {
    const chunk = record.outbound.subarray(0, service.limits.write_chunk)
    const written = await attempt(() => service.transport.write(record.conn, chunk))
    if (written instanceof Error) {
      record.closing = true
      return
    }
    const count = Number(written)
    if (!Number.isFinite(count) || count <= 0) return
    counts.written += count
    record.outbound = record.outbound.subarray(count)
  }
}
const close_record = async (service, record) => {
  await attempt(() => service.transport.close(record.conn))
}
const reap_connections = async (service, counts) => {
  const connections = service.control_socket.connections
  for (let index = connections.length - 1; index >= 0; index -= 1) {
    const record = connections[index]
    if (record.task !== null && record.task !== undefined) continue
    if (!record.closing && !(record.eof === true && record.outbound.length === 0)) continue
    connections.splice(index, 1)
    await close_record(service, record)
    counts.closed += 1
  }
}
export const control_socket_tick = async (service, counts) => {
  const state = service.control_socket
  if (state === null || state === undefined) return
  let accepted = 0
  for (const listener of state.listeners) {
    while (accepted < service.limits.accept_per_tick) {
      const conn = await attempt(() => service.transport.accept(listener.id))
      if (conn instanceof Error) {
        service.log(`control accept failed: ${conn.message}`)
        break
      }
      if (conn === null || conn === undefined) break
      accepted += 1
      counts.accepted += 1
      if (state.connections.length >= service.limits.max_clients) {
        await attempt(() => service.transport.close(conn))
        continue
      }
      add_connection(service, listener, conn)
    }
  }
  for (const record of [...state.connections]) {
    if (record.closing || record.eof) continue
    await read_connection(service, record, counts)
  }
  const started = []
  for (const record of [...state.connections]) {
    if (record.pending.length > 0 && (record.task === null || record.task === undefined)) {
      started.push(process_connection(service, record))
    }
  }
  if (started.length > 0) {
    // Fast control ops settle through the microtask queue; a slow one keeps
    // running in the background so actions on another connection are not held
    // behind it.
    let settled = false
    const all = Promise.allSettled(started).finally(() => {
      settled = true
    })
    for (let turn = 0; turn < 64 && !settled; turn += 1) await Promise.resolve()
    if (settled) await all
  }
  for (const record of [...state.connections]) {
    if (record.outbound.length > 0) await flush_connection(service, record, counts)
  }
  await reap_connections(service, counts)
}
export const stop_control_socket = async (service) => {
  const state = service.control_socket
  if (state === null || state === undefined) return
  for (const record of [...state.connections]) await close_record(service, record)
  state.connections = []
  for (const listener of [...state.listeners]) {
    if (typeof service.transport.close_listener !== 'function') continue
    await attempt(() => service.transport.close_listener(listener.id))
  }
  state.listeners = []
}
