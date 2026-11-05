// channel — the X11 socket, opened through libdominux. The runtime's own client
// channel is not reachable through `rt:x11`, and the greeter's server requires
// MIT-MAGIC-COOKIE-1, so this is the smallest channel that can carry an auth
// block: exact reads, bounded blocking, and a non-blocking pump for events.

import { read_bytes, write_bytes } from '../backend/shim.js'
import { concat, packet_bytes, parse_event } from 'rt:x11/wire.js'

const SEND_BYTES = 1 << 20
const RECV_BYTES = 1 << 16
const HEADER_BYTES = 32
const RECV_TIMEOUT_MS = 200
const RECV_DEADLINE_MS = 5000
const POLLIN = 1
const CLOSED = 'x11: the server closed the connection'
const the_noop = () => {}

const connect_socket = async (shim, socket) => {
  const fd = await shim.connect_unix(socket)
  if (fd >= 0) return fd
  const errno = await shim.errno()
  const reason = await shim.strerror(errno)
  throw new Error(`x11: connect ${socket} failed: ${reason}`)
}

export const open_channel = async (socket, shim) => {
  const fd = await connect_socket(shim, socket)
  let send_ptr = null
  let recv_ptr = null
  let poll_ptr = null
  try {
    send_ptr = await shim.alloc(SEND_BYTES)
    recv_ptr = await shim.alloc(RECV_BYTES)
    poll_ptr = await shim.alloc(8)
  } catch (error) {
    await shim.close(fd).catch(the_noop)
    throw error
  }
  await shim.set_timeout(fd, RECV_TIMEOUT_MS)
  let pending = new Uint8Array(0)
  let ended = false
  let disposed = false

  const receive = async (count) => {
    const deadline = Date.now() + RECV_DEADLINE_MS
    while (pending.length < count) {
      const got = await shim.recv(fd, recv_ptr, RECV_BYTES)
      if (got === 0) throw new Error(CLOSED)
      if (got < 0) {
        if (Date.now() >= deadline) throw new Error(`${CLOSED}: no reply within ${RECV_DEADLINE_MS}ms`)
        continue
      }
      pending = concat([pending, await read_bytes(recv_ptr, got)])
    }
    const taken = pending.subarray(0, count)
    pending = pending.subarray(count)
    return taken
  }

  const read_packet = async () => {
    const head = await receive(HEADER_BYTES)
    const extra = packet_bytes(head) - HEADER_BYTES
    return extra === 0 ? head : concat([head, await receive(extra)])
  }

  const send = async (bytes) => {
    let offset = 0
    while (offset < bytes.length) {
      const chunk = bytes.subarray(offset, offset + SEND_BYTES)
      await write_bytes(send_ptr, chunk)
      let written = 0
      while (written < chunk.length) {
        const at = await shim.ptr_offset(send_ptr, written)
        const count = await shim.send(fd, at, chunk.length - written)
        if (count <= 0) throw new Error('x11: the server rejected the request')
        written += count
      }
      offset += chunk.length
    }
  }

  const poll_readable = async (ms = 0) => {
    const bytes = new Uint8Array(8)
    const view = new DataView(bytes.buffer)
    view.setInt32(0, fd, true)
    view.setInt16(4, POLLIN, true)
    await write_bytes(poll_ptr, bytes)
    const ready = await shim.poll(poll_ptr, 1, Math.max(0, Math.trunc(ms))).catch(() => 0)
    return ready > 0
  }

  const take_events = () => {
    const events = []
    while (pending.length >= HEADER_BYTES) {
      const total = packet_bytes(pending)
      if (pending.length < total) break
      events.push(parse_event(pending.subarray(0, total)))
      pending = pending.subarray(total)
    }
    return events
  }

  const pump = async () => {
    if (ended) return []
    if (!await poll_readable()) return []
    for (;;) {
      const got = await shim.recv(fd, recv_ptr, RECV_BYTES).catch(() => -1)
      if (got === 0) {
        ended = true
        return take_events()
      }
      if (got < 0) break
      pending = concat([pending, await read_bytes(recv_ptr, got)])
      if (!await poll_readable()) break
    }
    return take_events()
  }

  const close = () => {
    if (disposed) return Promise.resolve()
    disposed = true
    return Promise.all([
      shim.close(fd).catch(the_noop),
      shim.free(send_ptr).catch(the_noop),
      shim.free(recv_ptr).catch(the_noop),
      shim.free(poll_ptr).catch(the_noop),
    ])
  }

  return { shim, fd, send, receive, read_packet, pump, close, alive: () => !ended }
}
