import { noop } from '../../async.js'
import { create_client, keep_remainder, receive, take_output } from '../connection.js'
import {
  CLIENT_OUTPUT_LIMIT,
  CLIENT_STALL_MS,
  FLUSH_BUDGET_BYTES,
  FLUSH_BUDGET_MS,
  MAX_FDS,
  PEER_BYTES,
  READ_BUDGET,
  READ_CHUNK,
} from './constants.js'
const peer_address = async (shim, fd) => {
  const block = await shim.alloc(PEER_BYTES)
  const kind = await shim.peer_addr(fd, block, PEER_BYTES), text = kind > 0 ? await shim.cstring(block) : ''
  await shim.free(block)
  return text
}
export const accept_all = async (state, shim, listener, log) => {
  for (;;) {
    const fd = await shim.accept(listener.fd)
    if (fd < 0) break
    const address = listener.transport === 'tcp' ? await peer_address(shim, fd) : ''
    if (listener.transport === 'tcp') await shim.set_nodelay(fd)
    const client = create_client(state, fd, address, listener.transport)
    if (client === null) {
      await shim.close(fd)
      continue
    }
    log.debug('client', 'accepted', { id: client.id, fd, transport: listener.transport, address })
  }
}
const take_fds = async (shim, fd_block) => {
  const bytes = await shim.read_bytes(fd_block, MAX_FDS * 4)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), fds = []
  for (let index = 0; index < MAX_FDS; index++) {
    const fd = view.getInt32(index * 4, true)
    if (fd >= 0) fds.push(fd)
  }
  return fds
}
export const maybe_read = async (state, shim, client, buffer, fd_block) => {
  let drained = 0
  for (let reads = 0; reads < READ_BUDGET; reads++) {
    const got = await shim.recv_fds(client.fd, buffer, READ_CHUNK, fd_block, MAX_FDS)
    if (got < 0) return drained > 0 ? drained : -1
    if (got === 0) return drained > 0 ? drained : 0
    receive(state, client, await shim.read_bytes(buffer, got), await take_fds(shim, fd_block))
    drained += got
  }
  return drained
}
export const close_fds = async (shim, fds) => {
  for (const fd of fds ?? []) {
    if (fd >= 0) await Promise.resolve().then(() => shim.close(fd)).catch(noop)
  }
}
const stall_check = async (client, output, sent, shim, log) => {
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
  await close_fds(shim, client.outFds)
  await close_fds(shim, client.fds)
  client.outFds = []
  client.fds = []
  client.pending = new Uint8Array(0)
  client.closed = true
  log.warn('client', 'output stalled, closing', { id: client.id, pending: output.bytes.length, ms: waited })
}
const take_ready = (client) => {
  if (client.pending.length > 0 && client.out.length === 0 && client.outFds.length === 0) {
    return { bytes: client.pending, fds: [] }
  }
  return take_output(client)
}
const over_budget = (deadline, sent) => sent >= FLUSH_BUDGET_BYTES || Date.now() >= deadline
const slice_budget = (until) => Math.min(Date.now() + FLUSH_BUDGET_MS, until)
const fd_block_of = async (state, shim, fds) => {
  const cache = state.fdBlockCache ?? (state.fdBlockCache = { block: null })
  if (cache.block === null) cache.block = await shim.alloc(64 * 4)
  const bytes = new Uint8Array(fds.length * 4), view = new DataView(bytes.buffer)
  fds.forEach((fd, index) => view.setInt32(index * 4, fd, true))
  await shim.write_bytes(cache.block, bytes)
  return cache.block
}
const send_output = async (state, shim, client, buffer, output, sent) => {
  const slice = output.bytes.subarray(sent, sent + READ_CHUNK)
  await shim.write_bytes(buffer, slice)
  if (output.fds.length > 0 && sent === 0) {
    return shim.send_fds(client.fd, buffer, slice.length, await fd_block_of(state, shim, output.fds), output.fds.length)
  }
  return shim.send(client.fd, buffer, slice.length)
}
const write_output = async (state, shim, client, buffer, output, until = Infinity) => {
  if (output.bytes.length === 0) return 0
  const deadline = slice_budget(until)
  let sent = 0
  do {
    const written = await send_output(state, shim, client, buffer, output, sent)
    if (written <= 0) break
    sent += written
  } while (sent < output.bytes.length && !over_budget(deadline, sent))
  return sent
}
const settle_output = async (client, output, sent, shim, log) => {
  if (sent > 0) {
    await close_fds(shim, output.fds)
    client.outFds = []
  } else client.outFds = output.fds
  keep_remainder(client, output.bytes, sent)
  await stall_check(client, output, sent, shim, log)
}
export const flush_client = async (state, shim, client, buffer, log, until = Infinity) => {
  const output = take_ready(client)
  if (output === null) {
    client.stalledSince = 0
    return
  }
  const sent = await write_output(state, shim, client, buffer, output, until)
  await settle_output(client, output, sent, shim, log)
}
