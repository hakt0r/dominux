// control_socket — JSON-lines control listener and connections over the service transport.

const ENCODER = new TextEncoder()
const MAX_LINE = 65536
const MAX_WRITES_PER_TICK = 8
const the_error = (error) => error
const noop = () => {}

export const create_control_socket = () => ({
  listeners: [],
  connections: [],
  next_id: 1,
})

export const listen_control = async (service, options = {}) => {
  const path = typeof options.control_path === 'string' && options.control_path !== '' ? options.control_path : null
  const fd = Number.isInteger(options.control_fd) ? options.control_fd : null
  if (path === null && fd === null) return null
  if (typeof service.transport.listen !== 'function') return null
  const id = await Promise.resolve()
    .then(() => service.transport.listen('control', { kind: 'control', path, fd, mode: 0o600 }))
    .catch(the_error)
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
  const message = value instanceof Error ? value.message : 'audio: control failed'
  return JSON.stringify({ ok: false, error: message })
}

const consume_text = async (service, record, chunk) => {
  record.text += chunk
  for (;;) {
    const cut = record.text.indexOf('\n')
    if (cut < 0) break
    const line = record.text.slice(0, cut).replace(/\r$/, '')
    record.text = record.text.slice(cut + 1)
    const response = await Promise.resolve()
      .then(() => service.control_line(line))
      .catch(the_error)
    queue_text(record, response_text(response))
  }
  if (record.text.length > MAX_LINE) {
    record.text = ''
    queue_text(record, JSON.stringify({ ok: false, error: 'audio: control line too long' }))
    record.closing = true
  }
}

const read_connection = async (service, record, counts) => {
  const limit = Math.min(service.limits.read_chunk, service.limits.read_budget)
  for (let index = 0; index < service.limits.reads_per_client; index += 1) {
    const outcome = await Promise.resolve()
      .then(() => service.transport.read(record.conn, limit))
      .catch(the_error)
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
    await consume_text(service, record, record.decoder.decode(bytes, { stream: true }))
    if (record.closing) return
  }
}

const flush_connection = async (service, record, counts) => {
  for (let index = 0; index < MAX_WRITES_PER_TICK && record.outbound.length > 0; index += 1) {
    const chunk = record.outbound.subarray(0, service.limits.write_chunk)
    const written = await Promise.resolve()
      .then(() => service.transport.write(record.conn, chunk))
      .catch(the_error)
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
  await Promise.resolve().then(() => service.transport.close(record.conn)).catch(noop)
}

const reap_connections = async (service, counts) => {
  const connections = service.control_socket.connections
  for (let index = connections.length - 1; index >= 0; index -= 1) {
    const record = connections[index]
    if (record.closing) {
      connections.splice(index, 1)
      await close_record(service, record)
      counts.closed += 1
      continue
    }
    if (!record.eof || record.outbound.length > 0) continue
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
      const conn = await Promise.resolve()
        .then(() => service.transport.accept(listener.id))
        .catch(the_error)
      if (conn instanceof Error) {
        service.log(`control accept failed: ${conn.message}`)
        break
      }
      if (conn === null || conn === undefined) break
      accepted += 1
      counts.accepted += 1
      if (state.connections.length >= service.limits.max_clients) {
        await Promise.resolve().then(() => service.transport.close(conn)).catch(noop)
        continue
      }
      add_connection(service, listener, conn)
    }
  }
  for (const record of [...state.connections]) {
    if (record.closing || record.eof) continue
    await read_connection(service, record, counts)
  }
  for (const record of [...state.connections]) {
    if (record.outbound.length > 0) await flush_connection(service, record, counts)
  }
  await reap_connections(service, counts)
}

export const stop_control_socket = async (service) => {
  const state = service.control_socket
  if (state === null || state === undefined) return
  for (const record of [...state.connections]) {
    await close_record(service, record)
  }
  state.connections = []
  for (const listener of [...state.listeners]) {
    if (typeof service.transport.close_listener !== 'function') continue
    await Promise.resolve().then(() => service.transport.close_listener(listener.id)).catch(the_error)
  }
  state.listeners = []
}
