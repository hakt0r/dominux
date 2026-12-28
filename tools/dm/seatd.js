// seatd — the root DM coordinator's KMS lease broker, hosted on
// /run/dominux/seatd.sock (a function of the DM, not a standalone service).
// Requests are JSON lines; a successful lease reply carries the lease fd in
// SCM_RIGHTS ancillary data.

import { mkdir } from 'rt:io'
import { load_shim } from '../../src/backend/shim.js'
import { create_lease, revoke_lease } from '../../src/backend/lease.js'
import { set_master } from '../../src/backend/drm.js'
import {
  LEASE_FD_TOKEN,
  MAX_LEASE_LINE_BYTES,
  SEATD_SOCKET,
  decode_lease_frame,
  encode_lease_frame,
  error_reply,
  ok_reply,
  validate_lease_request,
} from '../../src/seat/leases.js'

export const SEATD_SOCKET_MODE = 0o600
export const BROKER_POLL_MS = 50
const POLLIN = 1
const POLLERR = 8
const POLLHUP = 16
const MAX_CLIENTS = 64

const the_error = (error) => error
const as_null = () => null

const seat_table = (config) => {
  if (config === null || config === undefined) return null
  if (typeof config !== 'object') return null
  if (config.seats !== null && typeof config.seats === 'object' && !Array.isArray(config.seats)) return config.seats
  return config
}

const card_of_seat = (config, seatId, card) => {
  const table = seat_table(config)
  if (table === null) return { ok: true }
  const seat = table[seatId]
  if (seat === undefined || seat === null) return { ok: false, message: `unknown seat ${seatId}` }
  const cards = Array.isArray(seat.cards) ? seat.cards : []
  if (cards.length > 0 && !cards.some((entry) => (typeof entry === 'string' ? entry : entry?.path) === card)) {
    return { ok: false, message: `card ${card} is not assigned to ${seatId}` }
  }
  return { ok: true }
}

const names_of = (objects) => [
  ...objects.crtcs.map((id) => `crtc:${id}`),
  ...objects.connectors.map((id) => `connector:${id}`),
  ...objects.planes.map((id) => `plane:${id}`),
]

const object_keys = (card, objects) => names_of(objects).map((name) => `${card}:${name}`)

const owned_by = (owners, keys) => {
  for (const key of keys) {
    const owner = owners.get(key)
    if (owner !== undefined) return owner
  }
  return null
}

export const create_lease_broker = (options = {}) => {
  const leases = new Map()
  const owners = new Map()
  const seats = options.seats ?? null
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const create = options.create_lease ?? null
  const revoke = options.revoke_lease ?? null
  const release = options.release_lease ?? null
  let next_id = Number.isInteger(options.first_lease_id) ? options.first_lease_id : 1

  const lease_meta = (lease) => ({
    leaseId: lease.leaseId,
    seat: lease.seat,
    card: lease.card,
    objects: lease.objects,
    createdAt: lease.createdAt,
  })

  const fail = (message, error = 'error') => ({ ok: true, reply: error_reply(message, error), fd: null })

  const allocate_id = (requested) => {
    if (Number.isInteger(requested) && requested >= 0 && !leases.has(requested)) return requested
    let candidate = next_id
    while (leases.has(candidate)) candidate += 1
    next_id = candidate + 1
    return candidate
  }

  const handle_lease = async (request) => {
    const allowed = card_of_seat(seats, request.seat, request.card)
    if (!allowed.ok) return fail(allowed.message, 'forbidden')
    const keys = object_keys(request.card, request.objects)
    const owner = owned_by(owners, keys)
    if (owner !== null) return fail(`object set is already leased (${owner.seat})`, 'busy')
    if (typeof create !== 'function') return fail('no DRM master available for leases', 'unsupported')
    const created = await Promise.resolve().then(() => create(request.card, request.objects)).catch(the_error)
    if (created instanceof Error) return fail(created.message, 'lease')
    if (created === null || created === undefined || created.ok === false) {
      return fail(created?.message ?? 'lease creation failed', created?.error ?? 'lease')
    }
    const leaseId = allocate_id(created.leaseId)
    const lease = {
      leaseId,
      seat: request.seat,
      card: request.card,
      objects: request.objects,
      createdAt: now(),
    }
    leases.set(leaseId, lease)
    for (const key of keys) owners.set(key, lease)
    return { ok: true, reply: ok_reply(leaseId), fd: created.fd ?? LEASE_FD_TOKEN }
  }

  const drop_lease = (lease) => {
    leases.delete(lease.leaseId)
    for (const [key, owner] of [...owners.entries()]) if (owner.leaseId === lease.leaseId) owners.delete(key)
  }

  const handle = async (raw) => {
    const checked = validate_lease_request(raw)
    if (!checked.ok) return fail(checked.errors.join('; '), 'invalid')
    const request = checked.request
    if (request.op === 'status') {
      return { ok: true, reply: { ok: true, leases: [...leases.values()].map(lease_meta) }, fd: null }
    }
    if (request.op === 'release') {
      const lease = leases.get(request.leaseId)
      if (lease === undefined) return fail(`unknown lease ${request.leaseId}`, 'notfound')
      if (typeof release === 'function') await Promise.resolve().then(() => release(lease)).catch(the_error)
      drop_lease(lease)
      return { ok: true, reply: ok_reply(request.leaseId), fd: null }
    }
    if (request.op === 'revoke') {
      const lease = leases.get(request.leaseId)
      if (lease === undefined) return fail(`unknown lease ${request.leaseId}`, 'notfound')
      if (typeof revoke === 'function') {
        const revoked = await Promise.resolve().then(() => revoke(lease)).catch(the_error)
        if (revoked instanceof Error) return fail(revoked.message, 'revoke')
        if (revoked && revoked.ok === false) return fail(revoked.message ?? 'revoke failed', 'revoke')
      }
      drop_lease(lease)
      return { ok: true, reply: ok_reply(request.leaseId), fd: null }
    }
    return handle_lease(request)
  }

  return {
    handle,
    leases: () => [...leases.values()].map(lease_meta),
    owner_of: (card, objects) => owned_by(owners, object_keys(card, objects)),
  }
}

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

const ready_of = (bytes, index) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return view.getInt16(index * 8 + 6, true)
}

const send_reply = async (shim, clientFd, reply, fd, buffers) => {
  const fds = Number.isInteger(fd) && fd >= 0 ? [fd] : []
  const encoded = encode_lease_frame(reply, fds)
  if (!encoded.ok) return new Error(encoded.errors[0])
  if (encoded.bytes.length > buffers.sendSize) {
    await shim.free(buffers.sendPtr).catch(the_error)
    buffers.sendPtr = await shim.alloc(encoded.bytes.length)
    buffers.sendSize = encoded.bytes.length
  }
  await shim.write_bytes(buffers.sendPtr, encoded.bytes)
  let sent = 0
  if (fds.length > 0) {
    await shim.write_bytes(buffers.fdPtr, fd_bytes(fds[0]))
    sent = await shim.send_fds(clientFd, buffers.sendPtr, encoded.bytes.length, buffers.fdPtr, 1).catch(the_error)
  } else {
    sent = await shim.send(clientFd, buffers.sendPtr, encoded.bytes.length).catch(the_error)
  }
  return sent instanceof Error ? sent : (sent === encoded.bytes.length ? null : new Error('seatd: short send'))
}

export const start_lease_broker = async (options = {}) => {
  const shim = options.shim ?? await load_shim()
  const socketPath = options.socketPath ?? SEATD_SOCKET
  const pollMs = options.pollMs ?? BROKER_POLL_MS
  const masterFds = new Map()
  const openedMasters = []
  const master_fd = async (card) => {
    if (masterFds.has(card)) return masterFds.get(card)
    if (typeof options.open_master === 'function') {
      const opened = await Promise.resolve().then(() => options.open_master(card)).catch(the_error)
      if (opened instanceof Error || !(opened >= 0)) return opened instanceof Error ? opened : new Error(`cannot open ${card}`)
      masterFds.set(card, opened)
      openedMasters.push(opened)
      return opened
    }
    const fd = await shim.open_card(card).catch(the_error)
    if (fd instanceof Error || !(fd >= 0)) return fd instanceof Error ? fd : new Error(`cannot open ${card}`)
    const owned = await Promise.resolve().then(() => set_master(fd)).catch(the_error)
    if (owned instanceof Error) {
      await shim.close(fd).catch(the_error)
      return owned
    }
    masterFds.set(card, fd)
    openedMasters.push(fd)
    return fd
  }
  const create = options.create_lease ?? (async (card, objects) => {
    const fd = await master_fd(card)
    if (fd instanceof Error) return fd
    return create_lease(fd, objects, { shim })
  })
  const revoke = options.revoke_lease ?? (async (lease) => {
    const fd = await master_fd(lease.card)
    if (fd instanceof Error) return fd
    return revoke_lease(fd, lease.leaseId, { shim })
  })
  const broker = create_lease_broker({
    seats: options.seats ?? null,
    create_lease: create,
    revoke_lease: revoke,
    release_lease: options.release_lease ?? null,
    now: options.now,
    first_lease_id: options.first_lease_id,
  })
  const directory = socketPath.slice(0, Math.max(0, socketPath.lastIndexOf('/')))
  if (directory !== '') await mkdir(directory).catch(the_error)
  const listener = await shim.socket_unix().catch(the_error)
  if (listener instanceof Error || listener < 0) return listener instanceof Error ? listener : new Error('seatd: socket failed')
  const bound = await shim.bind_unix(listener, socketPath, SEATD_SOCKET_MODE).catch(the_error)
  if (bound instanceof Error || bound < 0) {
    await shim.close(listener).catch(the_error)
    return bound instanceof Error ? bound : new Error(`seatd: bind ${socketPath} failed`)
  }
  const listening = await shim.listen(listener, 16).catch(the_error)
  if (listening instanceof Error || listening < 0) {
    await shim.close(listener).catch(the_error)
    return listening instanceof Error ? listening : new Error('seatd: listen failed')
  }
  const clients = new Map()
  const buffers = {
    pollPtr: await shim.alloc((MAX_CLIENTS + 1) * 8),
    recvPtr: await shim.alloc(MAX_LEASE_LINE_BYTES),
    sendPtr: await shim.alloc(1024),
    sendSize: 1024,
    fdPtr: await shim.alloc(4),
  }
  let running = true
  let loopError = null
  const close_client = async (fd) => {
    clients.delete(fd)
    await shim.close(fd).catch(the_error)
  }
  const handle_line = async (clientFd, state, line) => {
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

  const drain_client = async (clientFd, state) => {
    if (state.closed) return
    const got = await shim.recv(clientFd, buffers.recvPtr, MAX_LEASE_LINE_BYTES).catch(the_error)
    if (got instanceof Error || got <= 0) {
      state.closed = true
      await close_client(clientFd)
      return
    }
    const chunk = await shim.read_bytes(buffers.recvPtr, got)
    state.buffer = Uint8Array.from([...state.buffer, ...chunk])
    for (;;) {
      const end = state.buffer.indexOf(0x0a)
      if (end < 0) break
      const line = state.buffer.subarray(0, end + 1)
      state.buffer = state.buffer.subarray(end + 1)
      await handle_line(clientFd, state, line)
    }
    if (state.buffer.length > MAX_LEASE_LINE_BYTES) {
      state.closed = true
      await send_reply(shim, clientFd, error_reply('lease frame too large', 'invalid'), null, buffers)
      await close_client(clientFd)
    }
  }

  const accept_clients = async () => {
    for (;;) {
      if (clients.size >= MAX_CLIENTS) break
      const fd = await shim.accept(listener).catch(the_error)
      if (fd instanceof Error || fd < 0) break
      clients.set(fd, { buffer: new Uint8Array(0), closed: false })
    }
  }

  const tick = async () => {
    if (!running) return false
    const fds = [listener, ...clients.keys()]
    const poll = encode_poll(fds)
    await shim.write_bytes(buffers.pollPtr, poll)
    const ready = await shim.poll(buffers.pollPtr, fds.length, pollMs).catch(the_error)
    if (ready instanceof Error || ready <= 0) return false
    const revents = await shim.read_bytes(buffers.pollPtr, poll.length)
    for (let index = 0; index < fds.length; index += 1) {
      if (!running) break
      const events = ready_of(revents, index)
      if ((events & POLLIN) === 0) {
        if (index > 0 && (events & (POLLERR | POLLHUP)) !== 0) await close_client(fds[index])
        continue
      }
      if (index === 0) {
        await accept_clients()
        continue
      }
      const state = clients.get(fds[index])
      if (state !== undefined) await drain_client(fds[index], state)
    }
    return true
  }

  const yield_loop = () => new Promise((resolve) => setTimeout(resolve, 0))

  const loop = async () => {
    while (running) {
      try {
        await tick()
      } catch (error) {
        loopError = error
        await new Promise((resolve) => setTimeout(resolve, pollMs))
      }
      await yield_loop()
    }
  }

  const runningLoop = loop()
  runningLoop.catch(the_error)

  const stop = async () => {
    if (!running) return null
    running = false
    await runningLoop.catch(the_error)
    for (const fd of [...clients.keys()]) await shim.close(fd).catch(the_error)
    clients.clear()
    await shim.close(listener).catch(the_error)
    await shim.free(buffers.pollPtr).catch(the_error)
    await shim.free(buffers.recvPtr).catch(the_error)
    await shim.free(buffers.sendPtr).catch(the_error)
    await shim.free(buffers.fdPtr).catch(the_error)
    for (const fd of openedMasters) await shim.close(fd).catch(the_error)
    openedMasters.length = 0
    masterFds.clear()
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

export const is_seatd_request = (value) => typeof value === 'object' && value !== null && typeof value.op === 'string'
export const lease_reply_id = (reply) => (reply?.ok === true && Number.isInteger(reply.leaseId) ? reply.leaseId : null)
