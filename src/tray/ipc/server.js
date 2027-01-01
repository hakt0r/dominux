import { chmod, closeFd, mkdir, remove, stat } from 'rt:io'
import { unix } from 'rt:net'
import { waitAny } from 'rt:os'
import { attempt, noop, the_error } from '../../async.js'
import { create_frame_decoder, encode_frame, MAX_FRAME_BYTES } from './protocol.js'

const MAX_CLIENTS = 64
const DEFAULT_QUEUE = 2 * MAX_FRAME_BYTES
const SOCKET_TYPE_MASK = 0o170000
const SOCKET_TYPE = 0o140000
const READ_EVENTS = 1 | 8 | 16 | 0x2000
const WRITE_EVENTS = 4 | 8 | 16 | 0x2000
const SEND_CHUNK = 65536
const SEND_TIMEOUT_MS = 50
const is_timeout = (error) =>
  error?.name === 'TimeoutError' || error?.name === 'TimedOut' || error?.code === 'ETIMEDOUT'
const is_would_block = (error) =>
  is_timeout(error) || error?.code === 'EAGAIN' || error?.code === 'WouldBlock' || error?.code === 'Busy' ||
  error?.errno === 11
const is_abort = (error) => error?.name === 'AbortError' || error?.code === 'ABORT_ERR'
const bytes_of = (data) => {
  if (data === null || data === undefined) return new Uint8Array(0)
  if (typeof data.retain === 'function') return data.retain()
  if (data instanceof Uint8Array) return data.slice()
  return new Uint8Array(data)
}
const close_received_fd = (fd) => {
  if (!Number.isInteger(fd) || fd < 0) return
  try {
    const result = closeFd(fd)
    if (result && typeof result.catch === 'function') result.catch(noop)
  } catch (error) {
    noop()
  }
}
const ensure_dir = async (path) => {
  const cut = path.lastIndexOf('/')
  const dir = cut <= 0 ? '' : path.slice(0, cut)
  if (dir === '' || dir === '/') return
  await attempt(() => mkdir(dir)).catch(noop)
  await attempt(() => chmod(dir, 0o700)).catch(noop)
}
const mark_closing = (state, client) => {
  if (client.closed || client.closing) return null
  client.closing = true
  client.woken = true
  if (client.wait_controller !== null) {
    const controller = client.wait_controller
    client.wait_controller = null
    controller.abort()
  }
  return null
}
const flush_client = async (state, client) => {
  client.write_blocked = false
  while (!client.closed && !client.closing && client.queue.length > 0 && state.active) {
    const head = client.queue[0]
    const chunk = head.length > SEND_CHUNK ? head.subarray(0, SEND_CHUNK) : head
    const sent = await attempt(() => client.socket.sendmsg(chunk, [], { timeout: SEND_TIMEOUT_MS }))
    if (sent instanceof Error) {
      if (is_would_block(sent)) {
        client.write_blocked = true
        return
      }
      mark_closing(state, client)
      return
    }
    const count = Number(sent)
    if (!Number.isFinite(count) || count <= 0) {
      client.write_blocked = true
      return
    }
    if (count >= head.length) {
      client.queue.shift()
      client.queued -= head.length
      continue
    }
    client.queue[0] = head.subarray(count)
    client.queued -= count
  }
}
const send_result = async (state, client, result) => {
  if (result === null || result === undefined) return
  if (result instanceof Error) {
    send_to_client(state, client, { v: 1, type: 'error', message: result.message })
    return
  }
  for (const entry of Array.isArray(result) ? result : [result]) {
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
export const send_to_client = (state, client, message, payload = null) => {
  if (client.closed || client.closing) return new Error('tray ipc: client is closed')
  const bytes = encode_frame(message, payload)
  if (bytes instanceof Error) return bytes
  if (client.queued + bytes.length > state.max_queue_bytes) {
    mark_closing(state, client)
    return new Error('tray ipc: client outbound queue overflowed')
  }
  client.queue.push(bytes)
  client.queued += bytes.length
  client.woken = true
  if (client.wait_controller !== null) {
    const controller = client.wait_controller
    client.wait_controller = null
    controller.abort()
  }
  return null
}
const handle_bytes = async (state, client, bytes) => {
  if (bytes.length === 0) return
  const decoded = client.decoder.push(bytes)
  if (decoded.error !== null) {
    send_to_client(state, client, { v: 1, type: 'error', message: decoded.error.message })
    mark_closing(state, client)
    return
  }
  for (const frame of decoded.frames) {
    const result = await Promise.resolve().then(() => state.on_message(client, frame)).catch(the_error)
    await send_result(state, client, result)
    if (client.closing || client.closed) return
  }
}
const read_client = async (state, client, revents) => {
  const outcome = await attempt(() => client.socket.recvmsg({ timeout: 0 }))
  if (!state.active || client.closed || client.closing) return
  if (outcome instanceof Error) {
    if (is_timeout(outcome) || is_abort(outcome)) return
    mark_closing(state, client)
    return
  }
  if (outcome === null || outcome === undefined) {
    if ((revents & (8 | 16 | 0x2000)) !== 0) mark_closing(state, client)
    return
  }
  const fds = Array.isArray(outcome.fds) ? outcome.fds : []
  for (const fd of fds) close_received_fd(fd)
  const bytes = bytes_of(outcome.data)
  if (bytes.length === 0) return
  await handle_bytes(state, client, bytes)
}
const wait_client = async (state, client) => {
  const controller = new AbortController()
  client.wait_controller = controller
  if (client.woken || client.closing || client.queue.length > 0) {
    client.woken = false
    if (client.wait_controller === controller) client.wait_controller = null
    controller.abort()
    return true
  }
  const events = READ_EVENTS | (client.write_blocked ? WRITE_EVENTS : 0)
  const ready = await attempt(() =>
    waitAny([{ fd: client.fd, events }], { signal: controller.signal })
  )
  if (client.wait_controller === controller) client.wait_controller = null
  if (!state.active || client.closed || client.closing) return false
  if (ready instanceof Error) {
    if (is_abort(ready)) return true
    mark_closing(state, client)
    return false
  }
  if (ready.length === 0) return true
  const revents = ready[0].events ?? 0
  if ((revents & (8 | 16 | 0x2000)) !== 0) client.write_blocked = false
  if ((revents & READ_EVENTS) !== 0) await read_client(state, client, revents)
  return true
}
const client_loop = async (state, client) => {
  while (state.active && !client.closed && !client.closing) {
    if (client.woken || client.queue.length > 0 || client.write_blocked) {
      client.woken = false
      await flush_client(state, client)
      if (client.closing || client.closed) break
    }
    if (!state.active || client.closed || client.closing) break
    if (!await wait_client(state, client)) break
  }
  if (client.closed) return
  client.closed = true
  client.closing = true
  state.clients.delete(client.fd)
  if (!client.socket.closed) await attempt(() => client.socket.close()).catch(noop)
  if (typeof state.on_close === 'function') {
    await Promise.resolve().then(() => state.on_close(client)).catch(noop)
  }
}
const accept_loop = async (state) => {
  while (state.active) {
    const ready = await attempt(() =>
      waitAny([{ fd: state.listener.fd, events: READ_EVENTS }], { signal: state.stop.signal })
    )
    if (!state.active) break
    if (ready instanceof Error) {
      if (is_abort(ready)) continue
      break
    }
    if (ready.length === 0) continue
    while (state.active && state.clients.size < state.max_clients) {
      const socket = await attempt(() => state.listener.accept({ timeout: 0 }))
      if (socket instanceof Error || socket === null || socket === undefined) break
      const client = {
        id: state.next_client,
        fd: socket.fd,
        socket,
        decoder: create_frame_decoder(),
        queue: [],
        queued: 0,
        closing: false,
        closed: false,
        woken: false,
        write_blocked: false,
        wait_controller: null,
        context: {},
      }
      state.next_client += 1
      state.clients.set(socket.fd, client)
      if (typeof state.on_client === 'function') {
        await Promise.resolve().then(() => state.on_client(client)).catch(noop)
      }
      const task = client_loop(state, client).catch(the_error)
      state.tasks.add(task)
      task.finally(() => state.tasks.delete(task))
    }
  }
}
const denied = (error) =>
  error?.errno === 13 || error?.errno === 1 || error?.code === 'EACCES' || error?.code === 'EPERM'
const existing_control = async (path) => {
  const info = await attempt(() => stat(path))
  if (info === null || info === undefined || info instanceof Error) return 'absent'
  if ((Number(info.mode ?? 0) & SOCKET_TYPE_MASK) !== SOCKET_TYPE) return 'occupied'
  const connected = await attempt(() => unix.connect({ path }))
  if (connected instanceof Error) return denied(connected) ? 'live' : 'stale'
  await attempt(() => connected.close())
  return 'live'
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
  await attempt(() => remove(path)).catch(noop)
  return null
}
const bind_listener = async (options) => {
  if (Number.isInteger(options.fd) && options.fd >= 0) {
    const adopted = await attempt(() => unix.listen({ fd: options.fd }, { backlog: options.backlog ?? 16 }))
    if (adopted instanceof Error) return adopted
    if (options.path) await attempt(() => chmod(options.path, 0o600)).catch(noop)
    return { ok: true, listener: adopted, standalone: false }
  }
  if (typeof options.path !== 'string' || options.path === '') {
    return new Error('tray ipc: control socket path or inherited fd is required')
  }
  await ensure_dir(options.path)
  const conflict = await clear_existing(options.path)
  if (conflict instanceof Error) return conflict
  const bound = await attempt(() =>
    unix.listen({ path: options.path }, { mode: 0o600, backlog: options.backlog ?? 16 })
  )
  if (bound instanceof Error) return bound
  await attempt(() => chmod(options.path, 0o600)).catch(noop)
  return { ok: true, listener: bound, standalone: true }
}
export const create_ipc_server = async (options = {}) => {
  const bound = await bind_listener(options)
  if (bound instanceof Error) return bound
  const state = {
    listener: bound.listener,
    fd: bound.listener.fd,
    path: typeof options.path === 'string' && options.path !== '' ? options.path : null,
    standalone: bound.standalone,
    active: true,
    closed: false,
    clients: new Map(),
    tasks: new Set(),
    next_client: 1,
    max_clients: Number.isInteger(options.max_clients) ? options.max_clients : MAX_CLIENTS,
    max_queue_bytes: Number.isInteger(options.max_queue_bytes) ? options.max_queue_bytes : DEFAULT_QUEUE,
    on_message: typeof options.on_message === 'function' ? options.on_message : noop,
    on_client: typeof options.on_client === 'function' ? options.on_client : null,
    on_close: typeof options.on_close === 'function' ? options.on_close : null,
    stop: new AbortController(),
    accept_task: null,
  }
  state.wake = () => {}
  state.accept_task = accept_loop(state).catch(the_error)
  const close = async () => {
    if (state.closed) return true
    state.closed = true
    state.active = false
    state.stop.abort()
    for (const client of state.clients.values()) mark_closing(state, client)
    await attempt(() => state.accept_task)
    await Promise.allSettled([...state.tasks])
    for (const client of [...state.clients.values()]) {
      client.closed = true
      if (!client.socket.closed) await attempt(() => client.socket.close()).catch(noop)
      state.clients.delete(client.fd)
    }
    await attempt(() => state.listener.close()).catch(noop)
    if (state.standalone && state.path !== null) await attempt(() => remove(state.path)).catch(noop)
    return true
  }
  return {
    fd: state.fd,
    path: state.path,
    standalone: state.standalone,
    state,
    get closed() {
      return state.closed
    },
    clients: () => state.clients.size,
    client_list: () => [...state.clients.values()],
    send: (client, message, payload = null) => send_to_client(state, client, message, payload),
    broadcast: (message, payload = null) => {
      for (const client of state.clients.values()) send_to_client(state, client, message, payload)
    },
    close,
  }
}
