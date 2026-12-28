import { mkdir } from 'rt:io'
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
import { attempt, the_error } from '../../src/async.js'
import { create_lease_broker } from './seatd-broker.js'
export { create_lease_broker }
const POLLIN = 1
const POLLERR = 8
const POLLHUP = 16
const MAX_CLIENTS = 64
const SOCKET_MODE = 0o600
const fd_bytes = (fd) => {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setInt32(0, fd, true)
  return bytes
}
const encode_poll = (entries) => {
  const bytes = new Uint8Array(entries.length * 8)
  const view = new DataView(bytes.buffer)
  entries.forEach((fd, index) => {
    view.setInt32(index * 8, fd, true)
    view.setInt16(index * 8 + 4, POLLIN, true)
    view.setInt16(index * 8 + 6, 0, true)
  })
  return bytes
}
const ready_of = (bytes, index) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt16(index * 8 + 6, true)
const grow_buffer = async (shim, buffers, size) => {
  await shim.free(buffers.sendPtr).catch(the_error)
  buffers.sendPtr = await shim.alloc(size)
  buffers.sendSize = size
}
const send_frame = async (shim, clientFd, buffers, bytes, fds) => {
  if (fds.length === 0) return shim.send(clientFd, buffers.sendPtr, bytes.length).catch(the_error)
  await shim.write_bytes(buffers.fdPtr, fd_bytes(fds[0]))
  return shim.send_fds(clientFd, buffers.sendPtr, bytes.length, buffers.fdPtr, 1).catch(the_error)
}
const send_reply = async (shim, clientFd, reply, fd, buffers) => {
  const fds = Number.isInteger(fd) && fd >= 0 ? [fd] : []
  const encoded = encode_lease_frame(reply, fds)
  if (!encoded.ok) return new Error(encoded.errors[0])
  if (encoded.bytes.length > buffers.sendSize) await grow_buffer(shim, buffers, encoded.bytes.length)
  await shim.write_bytes(buffers.sendPtr, encoded.bytes)
  const sent = await send_frame(shim, clientFd, buffers, encoded.bytes, fds)
  if (sent instanceof Error) return sent
  return sent === encoded.bytes.length ? null : new Error('seatd: short send')
}
const open_master_fd = async (options, shim, card) => {
  if (typeof options.open_master === 'function') {
    const opened = await attempt(() => options.open_master(card))
    if (opened instanceof Error || !(opened >= 0)) {
      return opened instanceof Error ? opened : new Error(`cannot open ${card}`)
    }
    return opened
  }
  const fd = await shim.open_card(card).catch(the_error)
  if (fd instanceof Error || !(fd >= 0)) return fd instanceof Error ? fd : new Error(`cannot open ${card}`)
  const owned = await attempt(() => set_master(fd))
  if (owned instanceof Error) {
    await shim.close(fd).catch(the_error)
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
const bind_listener = async (shim, socketPath) => {
  const listener = await shim.socket_unix().catch(the_error)
  if (listener instanceof Error || listener < 0) {
    return listener instanceof Error ? listener : new Error('seatd: socket failed')
  }
  const close_with = async (error, message) => {
    await shim.close(listener).catch(the_error)
    return error instanceof Error ? error : new Error(message)
  }
  const bound = await shim.bind_unix(listener, socketPath, SOCKET_MODE).catch(the_error)
  if (bound instanceof Error || bound < 0) return close_with(bound, `seatd: bind ${socketPath} failed`)
  const listening = await shim.listen(listener, 16).catch(the_error)
  if (listening instanceof Error || listening < 0) return close_with(listening, 'seatd: listen failed')
  return listener
}
const make_buffers = async (shim) => ({
  pollPtr: await shim.alloc((MAX_CLIENTS + 1) * 8),
  recvPtr: await shim.alloc(MAX_LEASE_LINE_BYTES),
  sendPtr: await shim.alloc(1024),
  sendSize: 1024,
  fdPtr: await shim.alloc(4),
})
const handle_line = async ({ shim, broker, buffers }, clientFd, state, line) => {
  const decoded = decode_lease_frame(line, [])
  if (!decoded.ok) {
    await send_reply(shim, clientFd, error_reply(decoded.errors.join('; '), 'invalid'), null, buffers)
    return
  }
  const result = await broker.handle(decoded.message)
  if (result === null || result === undefined) return
  const sent = await send_reply(shim, clientFd, result.reply, result.fd ?? null, buffers)
  if (result.ok === true && Number.isInteger(result.fd) && result.fd >= 0) {
    await shim.close(result.fd).catch(the_error)
  }
  if (sent instanceof Error) state.error = sent.message
}
const close_client = async (shim, clients, fd) => {
  clients.delete(fd)
  await shim.close(fd).catch(the_error)
}
const drain_lines = async (context, clientFd, state) => {
  const { shim, buffers } = context
  for (;;) {
    const end = state.buffer.indexOf(0x0a)
    if (end < 0) break
    const line = state.buffer.subarray(0, end + 1)
    state.buffer = state.buffer.subarray(end + 1)
    await handle_line(context, clientFd, state, line)
  }
  if (state.buffer.length > MAX_LEASE_LINE_BYTES) {
    state.closed = true
    await send_reply(shim, clientFd, error_reply('lease frame too large', 'invalid'), null, buffers)
    await close_client(shim, context.clients, clientFd)
  }
}
const drain_client = async (context, clientFd, state) => {
  if (state.closed) return
  const { shim, buffers, clients } = context
  const got = await shim.recv(clientFd, buffers.recvPtr, MAX_LEASE_LINE_BYTES).catch(the_error)
  if (got instanceof Error || got <= 0) {
    state.closed = true
    await close_client(shim, clients, clientFd)
    return
  }
  const chunk = await shim.read_bytes(buffers.recvPtr, got)
  state.buffer = Uint8Array.from([...state.buffer, ...chunk])
  await drain_lines(context, clientFd, state)
}
const accept_clients = async (shim, listener, clients) => {
  while (clients.size < MAX_CLIENTS) {
    const fd = await shim.accept(listener).catch(the_error)
    if (fd instanceof Error || fd < 0) break
    clients.set(fd, { buffer: new Uint8Array(0), closed: false })
  }
}
const poll_ready = async (context, fds) => {
  const { shim, buffers, pollMs } = context
  const poll = encode_poll(fds)
  await shim.write_bytes(buffers.pollPtr, poll)
  const ready = await shim.poll(buffers.pollPtr, fds.length, pollMs).catch(the_error)
  if (ready instanceof Error || ready <= 0) return null
  return shim.read_bytes(buffers.pollPtr, poll.length)
}
const handle_poll_events = async (context, listener, fds, revents, is_running) => {
  const { shim, clients } = context
  for (let index = 0; index < fds.length; index += 1) {
    if (!is_running()) break
    const events = ready_of(revents, index)
    if ((events & POLLIN) === 0) {
      if (index > 0 && (events & (POLLERR | POLLHUP)) !== 0) await close_client(shim, clients, fds[index])
      continue
    }
    if (index === 0) {
      await accept_clients(shim, listener, clients)
      continue
    }
    const state = clients.get(fds[index])
    if (state !== undefined) await drain_client(context, fds[index], state)
  }
}
const tick = async (context, listener, is_running) => {
  if (!is_running()) return false
  const fds = [listener, ...context.clients.keys()]
  const revents = await poll_ready(context, fds)
  if (revents === null) return false
  await handle_poll_events(context, listener, fds, revents, is_running)
  return true
}
const close_resources = async (shim, clients, listener, buffers, openedMasters, masterFds) => {
  for (const fd of [...clients.keys()]) await shim.close(fd).catch(the_error)
  clients.clear()
  await shim.close(listener).catch(the_error)
  for (const ptr of [buffers.pollPtr, buffers.recvPtr, buffers.sendPtr, buffers.fdPtr]) {
    await shim.free(ptr).catch(the_error)
  }
  for (const fd of openedMasters) await shim.close(fd).catch(the_error)
  openedMasters.length = 0
  masterFds.clear()
}
export const start_lease_broker = async (options = {}) => {
  const shim = options.shim ?? await load_shim()
  const socketPath = options.socketPath ?? SEATD_SOCKET
  const pollMs = options.pollMs ?? 50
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
  const listener = await bind_listener(shim, socketPath)
  if (listener instanceof Error) return listener
  const clients = new Map()
  const buffers = await make_buffers(shim)
  let running = true
  let loopError = null
  const context = { shim, broker, buffers, clients, pollMs }
  const is_running = () => running
  const loop = async () => {
    while (running) {
      try {
        await tick(context, listener, is_running)
      } catch (error) {
        loopError = error
        await new Promise((resolve) => setTimeout(resolve, pollMs))
      }
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
  }
  const runningLoop = loop()
  runningLoop.catch(the_error)
  const stop = async () => {
    if (!running) return null
    running = false
    await runningLoop.catch(the_error)
    await close_resources(shim, clients, listener, buffers, openedMasters, masterFds)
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
