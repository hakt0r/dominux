import { readMemory, writeMemory } from 'rt:ffi'
import { load_shim } from '../../backend/shim.js'

const SEND_BYTES = 1 << 20
const RECV_BYTES = 1 << 16
const HEADER_BYTES = 32
const CLOSED = 'dominux bar: the server closed the connection'

const concat = (parts) => {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

const u32_at = (bytes, offset) =>
  (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0

export const open_channel = async (socket) => {
  const shim = await load_shim()
  const fd = await shim.connect_unix(socket)
  if (fd < 0) {
    const errno = await shim.errno()
    const reason = await shim.strerror(errno)
    throw new Error(`dominux bar: connect ${socket} failed: ${reason}`)
  }
  const send_ptr = await shim.alloc(SEND_BYTES)
  const recv_ptr = await shim.alloc(RECV_BYTES)
  let pending = new Uint8Array(0)

  const receive = async (count) => {
    while (pending.length < count) {
      const got = await shim.recv(fd, recv_ptr, RECV_BYTES)
      if (got <= 0) throw new Error(CLOSED)
      pending = concat([pending, await readMemory(recv_ptr, got)])
    }
    const taken = pending.subarray(0, count)
    pending = pending.subarray(count)
    return taken
  }

  const read_packet = async () => {
    const head = await receive(HEADER_BYTES)
    const extra = u32_at(head, 4) * 4
    return extra === 0 ? head : concat([head, await receive(extra)])
  }

  const send = async (bytes) => {
    let offset = 0
    while (offset < bytes.length) {
      const chunk = bytes.subarray(offset, offset + SEND_BYTES)
      await writeMemory(send_ptr, chunk)
      let written = 0
      while (written < chunk.length) {
        const at = await shim.ptr_offset(send_ptr, written)
        const count = await shim.send(fd, at, chunk.length - written)
        if (count <= 0) throw new Error('dominux bar: the server rejected the request')
        written += count
      }
      offset += chunk.length
    }
  }

  return { shim, fd, send, receive, read_packet, close: () => shim.close(fd) }
}
