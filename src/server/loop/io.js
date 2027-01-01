import { closeFd } from 'rt:io'
import { noop, the_error } from '../../async.js'
import { create_client, keep_remainder, receive, take_output } from '../connection.js'
import { tcp_peer_address } from '../peer.js'
import {
  CLIENT_OUTPUT_LIMIT,
  CLIENT_STALL_MS,
  FLUSH_BUDGET_BYTES,
  FLUSH_BUDGET_MS,
  READ_BUDGET,
  READ_CHUNK,
} from './constants.js'
import { POLLERR, POLLHUP, POLLOUT } from './poll.js'
const SEND_TIMEOUT_MS = 100
const close_fd_default = (fd) => Promise.resolve().then(() => closeFd(fd)).catch(the_error)
const is_timeout = (error) =>
  error instanceof Error && (error.name === 'TimeoutError' || error.name === 'TimedOut' || error.code === 'ETIMEDOUT')
const release_data = (data) => {
  if (data && typeof data.release === 'function') data.release()
}
export const has_output = (client) =>
  client.pending.length > 0 || client.out.length > 0 || client.outFds.length > 0
export const flush_due = (client, was_pending, events) => {
  if (!has_output(client)) return false
  if (client.closed) return true
  return !was_pending || (events & POLLOUT) !== 0
}
export const close_fds = async (fds, closer = close_fd_default) => {
  for (const fd of fds ?? []) {
    if (fd >= 0) await Promise.resolve().then(() => closer(fd)).catch(noop)
  }
  return null
}
export const accept_all = async (state, listener, log, options = {}) => {
  const stream = listener.listener ?? null
  if (stream === null || typeof stream.accept !== 'function') return 0
  const peer_address = options.peer_address ?? tcp_peer_address
  let accepted = 0
  for (;;) {
    const socket = await Promise.resolve().then(() => stream.accept({ timeout: 0 })).catch(the_error)
    if (socket instanceof Error) {
      log?.warn?.('server', 'accept failed', { error: socket.message })
      break
    }
    if (socket === null || socket === undefined) break
    let address = ''
    if (listener.transport === 'tcp') {
      const found = await Promise.resolve().then(() => peer_address(socket.fd, socket)).catch(the_error)
      address = found instanceof Error ? '' : found
      try {
        socket.setNoDelay(true)
      } catch (error) {
        noop()
      }
    }
    const client = create_client(state, socket.fd, address, listener.transport)
    if (client === null) {
      await Promise.resolve().then(() => socket.close()).catch(noop)
      continue
    }
    client.socket = socket
    accepted += 1
    log.debug('client', 'accepted', { id: client.id, fd: socket.fd, transport: listener.transport, address })
  }
  return accepted
}
export const maybe_read = async (state, client, events = 0) => {
  const socket = client?.socket ?? null
  if (socket === null || typeof socket.recvmsg !== 'function') return -1
  let drained = 0
  for (let reads = 0; reads < READ_BUDGET; reads++) {
    if (client.closed) return drained
    const message = await Promise.resolve().then(() => socket.recvmsg({ timeout: 0 })).catch(the_error)
    if (message instanceof Error) return drained > 0 ? drained : is_timeout(message) ? -1 : 0
    if (message === null || message === undefined) {
      if (drained > 0) return drained
      return (events & (POLLHUP | POLLERR)) !== 0 ? 0 : -1
    }
    const data = message.data instanceof Uint8Array ? message.data : new Uint8Array(0)
    const fds = Array.isArray(message.fds) ? message.fds : []
    if (data.length === 0 && fds.length === 0) {
      release_data(message.data)
      return drained > 0 ? drained : 0
    }
    receive(state, client, data, fds)
    release_data(message.data)
    drained += data.length
  }
  return drained
}
const drop_stalled = async (client, pending_bytes, waited, log, closer) => {
  await close_fds(client.outFds, closer)
  await close_fds(client.fds, closer)
  client.outFds = []
  client.fds = []
  client.pending = new Uint8Array(0)
  client.closed = true
  log.warn('client', 'output stalled, closing', { id: client.id, pending: pending_bytes, ms: waited })
}
export const check_stalled = async (client, log, closer = close_fd_default) => {
  if (client.closed || !has_output(client)) return false
  if (!(client.stalledSince > 0)) client.stalledSince = Date.now()
  const waited = Date.now() - client.stalledSince
  if (client.pending.length <= CLIENT_OUTPUT_LIMIT && waited < CLIENT_STALL_MS) return false
  await drop_stalled(client, client.pending.length, waited, log, closer)
  return true
}
const stall_check = async (client, output, sent, log, closer) => {
  if (sent === output.bytes.length) {
    client.stalledSince = 0
    return
  }
  if (sent > 0) {
    client.stalledSince = Date.now()
    return
  }
  if (!(client.stalledSince > 0)) client.stalledSince = Date.now()
  const waited = Date.now() - client.stalledSince
  if (client.pending.length <= CLIENT_OUTPUT_LIMIT && waited < CLIENT_STALL_MS) return
  await drop_stalled(client, output.bytes.length, waited, log, closer)
}
const take_ready = (client) => {
  if (client.pending.length > 0 && client.outFds.length === 0) {
    return { bytes: client.pending, fds: [] }
  }
  if (client.pending.length > 0 && client.out.length === 0) {
    const fds = client.outFds
    client.outFds = []
    return { bytes: client.pending, fds }
  }
  return take_output(client)
}
const over_budget = (deadline, sent) => sent >= FLUSH_BUDGET_BYTES || Date.now() >= deadline
const slice_budget = (until) => Math.min(Date.now() + FLUSH_BUDGET_MS, until)
const slice_timeout = (until) =>
  Math.max(1, Math.min(SEND_TIMEOUT_MS, Number.isFinite(until) ? until - Date.now() : SEND_TIMEOUT_MS))
const send_output = async (client, output, sent, until) => {
  const socket = client.socket ?? null
  if (socket === null || typeof socket.sendmsg !== 'function') return 0
  const slice = output.bytes.subarray(sent, sent + READ_CHUNK)
  const fds = output.fds.length > 0 && sent === 0 ? output.fds : []
  const written = await Promise.resolve()
    .then(() => socket.sendmsg(slice, fds, { timeout: slice_timeout(until) }))
    .catch(the_error)
  if (written instanceof Error) return is_timeout(written) ? 0 : -1
  return Number.isFinite(written) && written > 0 ? written : 0
}
const write_output = async (client, output, until = Infinity) => {
  if (output.bytes.length === 0) return 0
  const deadline = slice_budget(until)
  let sent = 0
  do {
    const written = await send_output(client, output, sent, until)
    if (written < 0) {
      client.closed = true
      break
    }
    if (written <= 0) break
    sent += written
  } while (sent < output.bytes.length && !over_budget(deadline, sent))
  return sent
}
const settle_output = async (client, output, sent, log, closer) => {
  if (sent > 0) {
    await close_fds(output.fds, closer)
    client.outFds = []
  } else client.outFds = output.fds
  keep_remainder(client, output.bytes, sent)
  await stall_check(client, output, sent, log, closer)
}
export const flush_client = async (state, client, log, until = Infinity, closer = close_fd_default) => {
  const output = take_ready(client)
  if (output === null) {
    client.stalledSince = 0
    return
  }
  const sent = await write_output(client, output, until)
  await settle_output(client, output, sent, log, closer)
}
