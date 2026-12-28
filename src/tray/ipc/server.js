// server — the service half of the framed Unix socket transport: binding or an
// inherited fd, per-client decoders and bounded outbound queues.

import { chmod, mkdir, remove, stat } from 'rt:io'
import { ERRNO, connect_unix, close as close_unix } from '../../backend/sock.js'
import { load_backend } from '../../backend/mesh.js'
import { create_frame_decoder, encode_frame, MAX_FRAME_BYTES } from './protocol.js'
import { POLL_READ, POLL_WRITE, READ_MAX, WAIT_MS, make_real_connection, sleep, wait_ready } from './connection.js'

const MAX_CLIENTS = 64
const DEFAULT_QUEUE = 2 * MAX_FRAME_BYTES
const SOCKET_TYPE_MASK = 0o170000
const SOCKET_TYPE = 0o140000
const the_error = (error) => error
const the_null = () => null
const noop = () => {}

const dirname_of = (path) => {
  const cut = path.lastIndexOf('/')
  return cut <= 0 ? '' : path.slice(0, cut)
}

const ensure_dir = async (path) => {
  const dir = dirname_of(path)
  if (dir === '' || dir === '/') return
  await mkdir(dir).catch(noop)
  await chmod(dir, 0o700).catch(noop)
}

const close_client = async (state, client) => {
  if (client.closing && client.closed) return
  client.closing = true
  if (client.closed) return
  client.closed = true
  state.clients.delete(client.fd)
  await client.connection.close().catch(noop)
  if (typeof state.on_close === 'function') await Promise.resolve().then(() => state.on_close(client)).catch(noop)
}

const drain_client = async (state, client) => {
  while (!client.closed && !client.closing && client.queue.length > 0) {
    const head = client.queue[0]
    const written = await client.connection.send(head).catch(the_error)
    if (written instanceof Error) return close_client(state, client)
    if (written === null || written === undefined) {
      const ready = await wait_ready(state.ops, client.connection.fd, POLL_WRITE)
      if (ready === 0) await sleep(WAIT_MS)
      continue
    }
    const count = Number(written)
    if (!Number.isFinite(count) || count <= 0) return close_client(state, client)
    if (count >= head.length) {
      client.queue.shift()
      client.queued -= head.length
      continue
    }
    client.queue[0] = head.subarray(count)
    client.queued -= count
  }
  return null
}

const schedule_drain = (state, client) => {
  if (client.draining !== null) return
  client.draining = drain_client(state, client)
    .catch(the_error)
    .then(() => {
      client.draining = null
      if (!client.closed && client.queue.length > 0) schedule_drain(state, client)
    })
}

export const send_to_client = (state, client, message, payload = null) => {
  if (client.closed || client.closing) return new Error('tray ipc: client is closed')
  const bytes = encode_frame(message, payload)
  if (bytes instanceof Error) return bytes
  if (client.queued + bytes.length > state.max_queue_bytes) {
    schedule_drain(state, client)
    close_client(state, client).catch(noop)
    return new Error('tray ipc: client outbound queue overflowed')
  }
  client.queue.push(bytes)
  client.queued += bytes.length
  schedule_drain(state, client)
  return null
}

const send_result = async (state, client, result) => {
  if (result === null || result === undefined) return
  if (result instanceof Error) {
    send_to_client(state, client, { v: 1, type: 'error', message: result.message })
    return
  }
  const list = Array.isArray(result) ? result : [result]
  for (const entry of list) {
    if (entry === null || entry === undefined) continue
    if (entry instanceof Error) {
      send_to_client(state, client, { v: 1, type: 'error', message: entry.message })
      continue
    }
    if (Array.isArray(entry.frames)) {
      for (const frame of entry.frames) send_to_client(state, client, frame.message ?? frame, frame.payload ?? null)
      continue
    }
    send_to_client(state, client, entry.message ?? entry, entry.payload ?? null)
  }
}

const client_loop = async (state, client) => {
  while (state.active && !client.closed && !client.closing) {
    const ready = await wait_ready(state.ops, client.connection.fd, POLL_READ)
    if (ready === 0) {
      await sleep(WAIT_MS)
      continue
    }
    const chunk = await client.connection.recv(READ_MAX).catch(the_error)
    if (chunk instanceof Error) break
    if (chunk === null || chunk === undefined) {
      await sleep(WAIT_MS)
      continue
    }
    const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(0)
    if (bytes.length === 0) break
    const decoded = client.decoder.push(bytes)
    if (decoded.error !== null) {
      send_to_client(state, client, { v: 1, type: 'error', message: decoded.error.message })
      break
    }
    for (const frame of decoded.frames) {
      const result = await Promise.resolve().then(() => state.on_message(client, frame)).catch(the_error)
      await send_result(state, client, result)
      if (client.closing || client.closed) break
    }
  }
  await close_client(state, client)
}

const accept_loop = async (state) => {
  while (state.active) {
    const accepted = await state.ops.accept(state.fd).catch(the_error)
    if (accepted instanceof Error) break
    if (accepted === null || accepted === undefined) {
      await sleep(WAIT_MS)
      continue
    }
    if (state.clients.size >= state.max_clients) {
      await state.ops.close(accepted).catch(noop)
      continue
    }
    if (typeof state.ops.set_nonblock === 'function') await state.ops.set_nonblock(accepted).catch(noop)
    const connection = make_real_connection(state.ops, accepted)
    const client = {
      id: state.next_client,
      fd: accepted,
      connection,
      decoder: create_frame_decoder(),
      queue: [],
      queued: 0,
      draining: null,
      closing: false,
      closed: false,
      context: {},
    }
    state.next_client += 1
    state.clients.set(accepted, client)
    if (typeof state.on_client === 'function') await Promise.resolve().then(() => state.on_client(client)).catch(noop)
    client_loop(state, client).catch(() => close_client(state, client))
  }
}

const denied = (error) =>
  error?.errno === ERRNO.EACCES || error?.errno === ERRNO.EPERM ||
  error?.code === 'EACCES' || error?.code === 'EPERM'

const existing_control = async (path) => {
  const info = await stat(path).catch(the_null)
  if (info === null || info === undefined) return 'absent'
  if ((Number(info.mode ?? 0) & SOCKET_TYPE_MASK) !== SOCKET_TYPE) return 'occupied'
  const connected = await Promise.resolve()
    .then(() => connect_unix(path))
    .catch(the_error)
  if (connected instanceof Error) return denied(connected) ? 'live' : 'stale'
  if (typeof connected === 'number' && connected >= 0) {
    await close_unix(connected).catch(noop)
    return 'live'
  }
  return 'stale'
}

const clear_existing = async (path) => {
  const existing = await existing_control(path)
  if (existing === 'absent') return null
  if (existing === 'live') {
    return Object.assign(new Error(`tray ipc: ${path} is owned by a running service`), { code: 'already-running' })
  }
  if (existing === 'occupied') {
    return Object.assign(new Error(`tray ipc: ${path} exists and is not a socket`), { code: 'socket-path-occupied' })
  }
  await remove(path).catch(noop)
  return null
}

const bind_listener = async (ops, options) => {
  if (Number.isInteger(options.fd) && options.fd >= 0) {
    if (typeof ops.set_nonblock === 'function') await ops.set_nonblock(options.fd).catch(noop)
    if (options.path) await chmod(options.path, 0o600).catch(noop)
    return { ok: true, fd: options.fd, standalone: false }
  }
  if (typeof options.path !== 'string' || options.path === '') {
    return new Error('tray ipc: control socket path or inherited fd is required')
  }
  await ensure_dir(options.path)
  const conflict = await clear_existing(options.path)
  if (conflict instanceof Error) return conflict
  const bound = await Promise.resolve()
    .then(() => ops.listen_unix({ path: options.path, mode: 0o600, backlog: options.backlog ?? 16 }))
    .catch(the_error)
  if (bound instanceof Error) return bound
  if (!Number.isInteger(bound?.fd) || bound.fd < 0) return new Error('tray ipc: listen did not return a socket')
  await chmod(options.path, 0o600).catch(noop)
  return { ok: true, fd: bound.fd, standalone: true }
}

export const create_ipc_server = async (options = {}) => {
  const ops = options.ops ?? await load_backend().catch(the_error)
  if (ops instanceof Error) return ops
  const bound = await bind_listener(ops, options)
  if (bound instanceof Error) return bound
  const state = {
    ops,
    fd: bound.fd,
    path: typeof options.path === 'string' && options.path !== '' ? options.path : null,
    standalone: bound.standalone,
    active: true,
    closed: false,
    clients: new Map(),
    next_client: 1,
    max_clients: Number.isInteger(options.max_clients) ? options.max_clients : MAX_CLIENTS,
    max_queue_bytes: Number.isInteger(options.max_queue_bytes) ? options.max_queue_bytes : DEFAULT_QUEUE,
    on_message: typeof options.on_message === 'function' ? options.on_message : noop,
    on_client: typeof options.on_client === 'function' ? options.on_client : null,
    on_close: typeof options.on_close === 'function' ? options.on_close : null,
    loop: null,
  }
  state.loop = accept_loop(state).catch(the_error)
  const close = async () => {
    if (state.closed) return true
    state.closed = true
    state.active = false
    await Promise.race([state.loop, sleep(WAIT_MS * 4 + 50)])
    for (const client of [...state.clients.values()]) await close_client(state, client)
    await state.ops.close(state.fd).catch(noop)
    if (state.standalone && state.path !== null) await remove(state.path).catch(noop)
    return true
  }
  return {
    fd: bound.fd,
    path: state.path,
    standalone: bound.standalone,
    get closed() {
      return state.closed
    },
    clients: () => state.clients.size,
    client_list: () => [...state.clients.values()],
    state,
    send: (client, message, payload = null) => send_to_client(state, client, message, payload),
    broadcast: (message, payload = null) => {
      for (const client of state.clients.values()) send_to_client(state, client, message, payload)
    },
    close,
  }
}
