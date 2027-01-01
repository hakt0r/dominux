import { mkdir, remove } from 'rt:io'
import { unix } from 'rt:net'
import { waitAny } from 'rt:os'
import { load_shim } from '../../src/backend/shim.js'
import { create_lease, revoke_lease } from '../../src/backend/lease.js'
import { set_master } from '../../src/backend/drm.js'
import {
  decode_lease_frame,
  encode_lease_frame,
  error_reply,
  MAX_LEASE_LINE_BYTES,
  SEATD_SOCKET,
} from '../../src/seat/leases.js'
import { attempt, noop, the_error } from '../../src/async.js'
import { create_lease_broker } from './seatd-broker.js'
export { create_lease_broker }
const READ_EVENTS = 1 | 8 | 16 | 0x2000
const SEND_TIMEOUT_MS = 5
const MAX_CLIENTS = 64
const SOCKET_MODE = 0o600
const is_ready_error = (error) =>
  error?.name === 'TimeoutError' || error?.name === 'TimedOut' || error?.code === 'ETIMEDOUT' ||
  error?.code === 'EAGAIN' || error?.code === 'WouldBlock'
const close_master = async (shim, fd) => {
  await attempt(() => shim.close(fd)).catch(noop)
}
const open_master_fd = async (options, shim, card) => {
  if (typeof options.open_master === 'function') {
    const opened = await attempt(() => options.open_master(card))
    if (opened instanceof Error || !(opened >= 0)) {
      return opened instanceof Error ? opened : new Error(`cannot open ${card}`)
    }
    return opened
  }
  const fd = await attempt(() => shim.open_card(card)).catch(the_error)
  if (fd instanceof Error || !(fd >= 0)) return fd instanceof Error ? fd : new Error(`cannot open ${card}`)
  const owned = await attempt(() => set_master(fd))
  if (owned instanceof Error) {
    await close_master(shim, fd)
    return owned
  }
  return fd
}
const make_master_fd = (options, shim, masterFds, openedMasters) => async (card) => {
  if (masterFds.has(card)) return masterFds.get(card)
  const opened = await open_master_fd(options, shim, card)
  if (opened instanceof Error) return opened
  masterFds.set(card, opened)
  openedMasters.push(opened)
  return opened
}
const default_create = (master_fd, shim) => async (card, objects) => {
  const fd = await master_fd(card)
  return fd instanceof Error ? fd : create_lease(fd, objects, { shim })
}
const default_revoke = (master_fd, shim) => async (lease) => {
  const fd = await master_fd(lease.card)
  return fd instanceof Error ? fd : revoke_lease(fd, lease.leaseId, { shim })
}
const bind_listener = async (socketPath) => {
  await attempt(() => remove(socketPath)).catch(noop)
  const listener = await attempt(() =>
    unix.listen({ path: socketPath }, { mode: SOCKET_MODE, backlog: 16 })
  )
  if (listener instanceof Error) {
    return new Error(`seatd: bind ${socketPath} failed: ${listener.message}`)
  }
  return listener
}
const send_frame = async (socket, bytes, fds) => {
  const sent = await attempt(() => socket.sendmsg(bytes, fds, { timeout: SEND_TIMEOUT_MS }))
  if (sent instanceof Error) return is_ready_error(sent) ? 0 : sent
  return Number(sent)
}
const send_reply = async (context, socket, reply, fd) => {
  const fds = Number.isInteger(fd) && fd >= 0 ? [fd] : []
  const encoded = encode_lease_frame(reply, fds)
  if (!encoded.ok) return new Error(encoded.errors[0])
  const sent = await send_frame(socket, encoded.bytes, fds)
  if (sent instanceof Error) return sent
  return sent === encoded.bytes.length ? null : new Error('seatd: short send')
}
const handle_line = async (context, socket, state, line) => {
  const decoded = decode_lease_frame(line, [])
  if (!decoded.ok) {
    await send_reply(context, socket, error_reply(decoded.errors.join('; '), 'invalid'), null)
    return
  }
  const result = await context.broker.handle(decoded.message)
  if (result === null || result === undefined) return
  const sent = await send_reply(context, socket, result.reply, result.fd ?? null)
  if (result.ok === true && Number.isInteger(result.fd) && result.fd >= 0) {
    await close_master(context.shim, result.fd)
  }
  if (sent instanceof Error) state.error = sent.message
}
const close_client = async (context, fd) => {
  const client = context.clients.get(fd)
  if (client === undefined) return
  client.closed = true
  context.clients.delete(fd)
  if (!client.socket.closed) await attempt(() => client.socket.close()).catch(noop)
}
const drain_lines = async (context, socket, state) => {
  for (;;) {
    const end = state.buffer.indexOf(0x0a)
    if (end < 0) break
    const line = state.buffer.subarray(0, end + 1)
    state.buffer = state.buffer.subarray(end + 1)
    await handle_line(context, socket, state, line)
  }
  if (state.buffer.length > MAX_LEASE_LINE_BYTES) {
    state.closed = true
    await send_reply(context, socket, error_reply('lease frame too large', 'invalid'), null)
    await close_client(context, socket.fd)
  }
}
const drain_client = async (context, socket, state, events) => {
  if (state.closed) return
  const message = await attempt(() => socket.recvmsg({ timeout: 0 }))
  if (message instanceof Error) {
    if (is_ready_error(message)) return
    state.closed = true
    await close_client(context, socket.fd)
    return
  }
  if (message === null || message === undefined) {
    state.closed = true
    await close_client(context, socket.fd)
    return
  }
  const fds = Array.isArray(message.fds) ? message.fds : []
  for (const fd of fds) await attempt(() => unix.closeFd(fd))
  const bytes = typeof message.data?.retain === 'function'
    ? message.data.retain()
    : message.data instanceof Uint8Array
    ? message.data.slice()
    : new Uint8Array(message.data ?? 0)
  if (bytes.length === 0) {
    if (fds.length === 0 && (events & (8 | 16 | 0x2000)) !== 0) {
      state.closed = true
      await close_client(context, socket.fd)
    }
    return
  }
  const merged = new Uint8Array(state.buffer.length + bytes.length)
  merged.set(state.buffer, 0)
  merged.set(bytes, state.buffer.length)
  state.buffer = merged
  await drain_lines(context, socket, state)
}
const accept_clients = async (context, listener) => {
  while (context.clients.size < MAX_CLIENTS) {
    const socket = await attempt(() => listener.accept({ timeout: 0 }))
    if (socket instanceof Error || socket === null || socket === undefined) return
    context.clients.set(socket.fd, {
      socket,
      buffer: new Uint8Array(0),
      closed: false,
      error: null,
    })
  }
}
const close_resources = async (shim, clients, listener, openedMasters, masterFds) => {
  for (const client of [...clients.values()]) {
    client.closed = true
    if (!client.socket.closed) await attempt(() => client.socket.close()).catch(noop)
  }
  clients.clear()
  await attempt(() => listener.close()).catch(noop)
  for (const fd of openedMasters) await close_master(shim, fd)
  openedMasters.length = 0
  masterFds.clear()
}
export const start_lease_broker = async (options = {}) => {
  const shim = options.shim ?? await load_shim()
  const socketPath = options.socketPath ?? SEATD_SOCKET
  const masterFds = new Map()
  const openedMasters = []
  const master_fd = make_master_fd(options, shim, masterFds, openedMasters)
  const broker = create_lease_broker({
    seats: options.seats ?? null,
    create_lease: options.create_lease ?? default_create(master_fd, shim),
    revoke_lease: options.revoke_lease ?? default_revoke(master_fd, shim),
    release_lease: options.release_lease ?? null,
    now: options.now,
    first_lease_id: options.first_lease_id,
  })
  const directory = socketPath.slice(0, Math.max(0, socketPath.lastIndexOf('/')))
  if (directory !== '') await mkdir(directory).catch(the_error)
  const listener = await bind_listener(socketPath)
  if (listener instanceof Error) return listener
  const clients = new Map()
  let running = true
  let loopError = null
  const controller = new AbortController()
  const context = { shim, broker, clients }
  const loop = async () => {
    while (running && !controller.signal.aborted) {
      const entries = [{ fd: listener.fd, events: READ_EVENTS }]
      for (const [fd] of clients) entries.push({ fd, events: READ_EVENTS })
      const waited = await attempt(() => waitAny(entries, { signal: controller.signal }))
      if (!running || controller.signal.aborted) break
      if (waited instanceof Error) {
        if (waited.name === 'AbortError' || waited.code === 'ABORT_ERR') break
        loopError = waited
        break
      }
      const ready = new Map(waited.map((entry) => [entry.fd, entry.events]))
      if (ready.has(listener.fd)) await accept_clients(context, listener)
      for (const [fd, state] of [...clients]) {
        if (!ready.has(fd)) continue
        const client = clients.get(fd)
        if (client === undefined) continue
        await drain_client(context, client.socket, client, ready.get(fd))
      }
    }
  }
  const runningLoop = loop().catch(the_error)
  const stop = async () => {
    if (!running) return null
    running = false
    controller.abort()
    await attempt(() => runningLoop).catch(noop)
    await close_resources(shim, clients, listener, openedMasters, masterFds)
    return null
  }
  return {
    socketPath,
    broker,
    stop,
    get error() {
      return loopError
    },
  }
}
