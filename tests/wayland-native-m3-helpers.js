// wayland-native-m3 — raw wire client checks the M3 globals, text-input-v3
// handshake and input-method-v2/popup/idle/activation events.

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

const decode_cstr = (bytes) => {
  const end = bytes.indexOf(0)
  return decoder.decode(end < 0 ? bytes : bytes.subarray(0, end))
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
    if (input === null) input = await libc.malloc.call(4096n)
    const got = Number(await libc.read.call(fd, input, 4096n))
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
  decode_cstr,
  decoder,
  encoder,
  i32,
  noop,
  open_native,
  poll_readable,
  POLLIN,
  probe,
  probed,
  read_string,
  request,
  SOCK_STREAM,
  SOCKADDR_UN_PATH,
  SOCKADDR_UN_SIZE,
  text,
  the_null,
  u32,
  write_bytes,
}
