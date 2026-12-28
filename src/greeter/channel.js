import { read_bytes, write_bytes } from '../backend/shim.js'
import { concat, packet_bytes, parse_event } from 'rt:x11/wire.js'
import { as_minus_one, as_zero, noop } from '../async.js'
const SEND_BYTES = 1 << 20,
  RECV_BYTES = 1 << 16,
  HEADER_BYTES = 32,
  RECV_TIMEOUT_MS = 200,
  RECV_DEADLINE_MS = 5000,
  POLLIN = 1
const CLOSED = 'x11: the server closed the connection'
const connect_socket = async (shim, socket) => {
  const fd = await shim.connect_unix(socket)
  if (fd >= 0) return fd
  throw new Error(`x11: connect ${socket} failed: ${await shim.strerror(await shim.errno())}`)
}
export const open_channel = async (socket, shim) => {
  const fd = await connect_socket(shim, socket), pointers = {}
  try {
    pointers.send = await shim.alloc(SEND_BYTES)
    pointers.recv = await shim.alloc(RECV_BYTES)
    pointers.poll = await shim.alloc(8)
  } catch (error) {
    await shim.close(fd).catch(noop)
    throw error
  }
  await shim.set_timeout(fd, RECV_TIMEOUT_MS)
  let pending = new Uint8Array(0), ended = false, disposed = false
  const receive = async (count) => {
    const deadline = Date.now() + RECV_DEADLINE_MS
    while (pending.length < count) {
      const got = await shim.recv(fd, pointers.recv, RECV_BYTES)
      if (got === 0) throw new Error(CLOSED)
      if (got < 0) {
        if (Date.now() >= deadline) throw new Error(`${CLOSED}: no reply within ${RECV_DEADLINE_MS}ms`)
        continue
      }
      pending = concat([pending, await read_bytes(pointers.recv, got)])
    }
    const taken = pending.subarray(0, count)
    pending = pending.subarray(count)
    return taken
  }
  const read_packet = async () => {
    const head = await receive(HEADER_BYTES), extra = packet_bytes(head) - HEADER_BYTES
    return extra === 0 ? head : concat([head, await receive(extra)])
  }
  const send = async (bytes) => {
    let offset = 0
    while (offset < bytes.length) {
      const chunk = bytes.subarray(offset, offset + SEND_BYTES)
      await write_bytes(pointers.send, chunk)
      let written = 0
      while (written < chunk.length) {
        const at = await shim.ptr_offset(pointers.send, written),
          count = await shim.send(fd, at, chunk.length - written)
        if (count <= 0) throw new Error('x11: the server rejected the request')
        written += count
      }
      offset += chunk.length
    }
  }
  const poll_readable = async (ms = 0) => {
    const bytes = new Uint8Array(8), view = new DataView(bytes.buffer)
    view.setInt32(0, fd, true)
    view.setInt16(4, POLLIN, true)
    await write_bytes(pointers.poll, bytes)
    return (await shim.poll(pointers.poll, 1, Math.max(0, Math.trunc(ms))).catch(as_zero)) > 0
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
    if (ended || !await poll_readable()) return []
    for (;;) {
      const got = await shim.recv(fd, pointers.recv, RECV_BYTES).catch(as_minus_one)
      if (got === 0) {
        ended = true
        return take_events()
      }
      if (got < 0) break
      pending = concat([pending, await read_bytes(pointers.recv, got)])
      if (!await poll_readable()) break
    }
    return take_events()
  }
  const close = () => {
    if (disposed) return Promise.resolve()
    disposed = true
    return Promise.all(
      [shim.close(fd), shim.free(pointers.send), shim.free(pointers.recv), shim.free(pointers.poll)].map((job) =>
        job.catch(noop)
      ),
    )
  }
  return { shim, fd, send, receive, read_packet, pump, close, alive: () => !ended }
}
