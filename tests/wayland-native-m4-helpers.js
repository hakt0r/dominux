// wayland-native-m4 — raw wire client checks pointer constraints, relative
// pointer, gestures, touch, dmabuf v5 feedback and the syncobj handshake.

import { dlopen, readMemory, writeMemory } from 'rt:ffi'

const the_null = () => null
const noop = () => {}
const CANDIDATES = Object.freeze([
  'native/libdominux-wl.so.1',
  'projects/dominux/native/libdominux-wl.so.1',
  '../native/libdominux-wl.so.1',
])
const AF_UNIX = 1
const SOCK_STREAM = 1
const POLLIN = 1
const SOCKADDR_UN_PATH = 2
const SOCKADDR_UN_SIZE = 110
const SOL_SOCKET = 1
const SCM_RIGHTS = 1
const O_RDWR = 2
const O_CREAT = 64
const encoder = new TextEncoder()
const decoder = new TextDecoder()

const open_native = async () => {
  for (const path of CANDIDATES) {
    const lib = await dlopen(path).catch(the_null)
    if (lib !== null) return { lib, path }
  }
  return null
}

const probe = async () => {
  const found = await open_native()
  if (found === null) return null
  const wayland = await dlopen('libwayland-server.so.0').catch(the_null)
  if (wayland === null) {
    await found.lib.close().catch(noop)
    return null
  }
  await wayland.close().catch(noop)
  return found
}

const poll_readable = async (libc, fd, timeout) => {
  const memory = await libc.malloc.call(8n)
  if (memory === null) return false
  const bytes = new Uint8Array(8)
  const view = new DataView(bytes.buffer)
  view.setInt32(0, fd, true)
  view.setInt16(4, POLLIN, true)
  await writeMemory(memory, bytes)
  const ready = Number(await libc.poll.call(memory, 1, timeout))
  const out = ready > 0 ? await readMemory(memory, 8) : null
  const revents = out === null ? 0 : new DataView(out.buffer, out.byteOffset, out.byteLength).getInt16(6, true)
  await libc.free.call(memory)
  return (revents & POLLIN) !== 0
}

const u32 = (value) => {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setUint32(0, value >>> 0, true)
  return bytes
}

const i32 = (value) => {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setInt32(0, value, true)
  return bytes
}

const text = (value) => {
  const bytes = encoder.encode(`${value}\0`)
  const pad = (4 - (bytes.length % 4)) % 4
  const out = new Uint8Array(4 + bytes.length + pad)
  new DataView(out.buffer).setUint32(0, bytes.length, true)
  out.set(bytes, 4)
  return out
}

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

const request = (object, opcode, ...payload) => {
  const body = concat(payload)
  const total = 8 + body.length
  const header = new Uint8Array(8)
  const view = new DataView(header.buffer)
  view.setUint32(0, object, true)
  view.setUint32(4, ((total << 16) | opcode) >>> 0, true)
  return concat([header, body])
}

const write_bytes = async (libc, fd, bytes) => {
  const memory = await libc.malloc.call(BigInt(bytes.length))
  await writeMemory(memory, bytes)
  const written = Number(await libc.write.call(fd, memory, BigInt(bytes.length)))
  await libc.free.call(memory)
  return written
}

const send_with_fd = async (libc, shim, fd, bytes, passed_fd) => {
  const data = await libc.malloc.call(BigInt(bytes.length))
  await writeMemory(data, bytes)
  const iov = await libc.malloc.call(16n)
  const control = await libc.malloc.call(24n)
  const header = await libc.malloc.call(56n)
  const iovBytes = new Uint8Array(16)
  const iovData = new DataView(iovBytes.buffer)
  iovData.setBigUint64(8, BigInt(bytes.length), true)
  await writeMemory(iov, iovBytes)
  await shim.poke_ptr(iov, 0, data)
  const controlBytes = new Uint8Array(24)
  const controlView = new DataView(controlBytes.buffer)
  controlView.setBigUint64(0, 20n, true)
  controlView.setInt32(8, SOL_SOCKET, true)
  controlView.setInt32(12, SCM_RIGHTS, true)
  controlView.setInt32(16, passed_fd, true)
  await writeMemory(control, controlBytes)
  const headerBytes = new Uint8Array(56)
  const headerView = new DataView(headerBytes.buffer)
  headerView.setBigUint64(24, 1n, true)
  headerView.setBigUint64(40, 24n, true)
  await writeMemory(header, headerBytes)
  await shim.poke_ptr(header, 16, iov)
  await shim.poke_ptr(header, 32, control)
  const sent = Number(await libc.sendmsg.call(fd, header, 0))
  if (sent < 0) {
    const errno_ptr = await libc.errno_loc.call()
    const errno = new DataView((await readMemory(errno_ptr, 4)).buffer).getInt32(0, true)
    throw new Error(`sendmsg failed errno=${errno}`)
  }
  await libc.free.call(data)
  await libc.free.call(iov)
  await libc.free.call(control)
  await libc.free.call(header)
  return sent
}

const read_string = (payload, offset) => {
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
  const length = view.getUint32(offset, true)
  const raw = payload.subarray(offset + 4, offset + 4 + Math.max(0, length - 1))
  return { value: decoder.decode(raw), next: offset + 4 + ((length + 3) & ~3) }
}

const create_reader = (symbols, libc, fd) => {
  const frames = []
  let pending = new Uint8Array(0)
  let input = null
  const parse = () => {
    while (pending.length >= 8) {
      const view = new DataView(pending.buffer, pending.byteOffset, pending.byteLength)
      const size = view.getUint32(4, true) >>> 16
      if (size < 8 || pending.length < size) break
      frames.push({
        object: view.getUint32(0, true),
        opcode: view.getUint32(4, true) & 0xffff,
        payload: pending.slice(8, size),
      })
      pending = pending.slice(size)
    }
  }
  const read = async () => {
    if (input === null) input = await libc.malloc.call(8192n)
    const got = Number(await libc.read.call(fd, input, 8192n))
    if (got <= 0) return
    pending = concat([pending, await readMemory(input, got)])
    parse()
  }
  const until = async (predicate, timeoutMs = 1500) => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      await symbols.dispatch.call(0)
      await symbols.flush.call()
      if (await poll_readable(libc, fd, 10)) await read()
      else await libc.sleep_us.call(2000)
      if (predicate(frames)) break
    }
    return frames
  }
  const close = async () => {
    if (input !== null) await libc.free.call(input)
    input = null
  }
  return { frames, until, close }
}

const probed = await probe()

export {
  AF_UNIX,
  CANDIDATES,
  concat,
  create_reader,
  decoder,
  encoder,
  i32,
  noop,
  O_CREAT,
  O_RDWR,
  open_native,
  poll_readable,
  POLLIN,
  probe,
  probed,
  read_string,
  request,
  SCM_RIGHTS,
  send_with_fd,
  SOCK_STREAM,
  SOCKADDR_UN_PATH,
  SOCKADDR_UN_SIZE,
  SOL_SOCKET,
  text,
  the_null,
  u32,
  write_bytes,
}
