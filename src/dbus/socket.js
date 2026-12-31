import { readMemory, writeMemory } from 'rt:ffi'
import { as_minus_one, as_zero, handler_for, noop, the_error } from '../async.js'
import { load_shim } from '../backend/shim.js'
import { parse_address } from './address.js'
const SEND_BYTES = 1 << 20
const RECV_BYTES = 1 << 16
const FD_BYTES = 64
const MAX_FDS = 16
const POLL_EVENTS = 8
const POLLIN = 1
const POLLOUT = 4
const POLLERR = 8
const POLLHUP = 16
const POLLNVAL = 32
const POLL_CLOSED = POLLERR | POLLHUP | POLLNVAL
const EAGAIN = 11
const SEND_DEADLINE_MS = 5000
const CLOSED = 'dbus: the bus closed the connection'
export const concat_bytes = (parts) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}
export const sleep_ms = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const recover = async (shim, fd, pointers) => {
  for (const pointer of pointers) if (pointer !== null) await shim.free(pointer).catch(noop)
  if (fd !== null) await shim.close(fd).catch(noop)
}
const allocate = async (shim) => {
  const pointers = [null, null, null, null]
  try {
    pointers[0] = await shim.alloc(SEND_BYTES)
    pointers[1] = await shim.alloc(RECV_BYTES)
    pointers[2] = await shim.alloc(POLL_EVENTS)
    pointers[3] = await shim.alloc(FD_BYTES)
    return pointers
  } catch (error) {
    await recover(shim, null, pointers)
    return error
  }
}
const connect_error = async (shim, path) => {
  const errno = await shim.errno().catch(as_minus_one)
  const reason = errno < 0 ? 'connect failed' : await shim.strerror(errno).catch(handler_for(`errno ${errno}`))
  return new Error(`dbus: connect ${path} failed: ${reason}`)
}
const send_error = async (shim, errno) => {
  const reason = errno < 0 ? `errno ${errno}` : await shim.strerror(errno).catch(handler_for(`errno ${errno}`))
  return Object.assign(new Error(`dbus: send failed: ${reason}`), { errno })
}
export const open_socket = async (address, options = {}) => {
  const endpoint = typeof address === 'string' ? parse_address(address) : address
  if (endpoint instanceof Error) return endpoint
  if (!endpoint || endpoint.transport !== 'unix') return new Error('dbus: only unix sockets are supported')
  if (typeof endpoint.path !== 'string') {
    return new Error('dbus: only filesystem unix sockets are supported by the client')
  }
  const shim = options.shim ?? await load_shim().catch(the_error)
  if (shim instanceof Error) return shim
  const fd = await shim.connect_unix(endpoint.path).catch(the_error)
  if (fd instanceof Error) return fd
  if (fd < 0) return connect_error(shim, endpoint.path)
  const pointers = await allocate(shim)
  if (pointers instanceof Error) return pointers
  await shim.set_nonblock(fd).catch(noop)
  return create_socket(shim, fd, pointers, options)
}
const read_fd_list = async (fd_ptr) => {
  const bytes = await readMemory(fd_ptr, FD_BYTES)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const fds = []
  for (let index = 0; index < MAX_FDS; index += 1) {
    const value = view.getInt32(index * 4, true)
    if (value >= 0) fds.push(value)
  }
  return fds
}
const dup_fds = async (shim, fds) => {
  const copies = []
  for (const [index, value] of fds.entries()) {
    const copy = await shim.dup(value).catch(the_error)
    await shim.close(value).catch(noop)
    if (copy instanceof Error || Number(copy) < 0) {
      for (const item of copies) await shim.close(item).catch(noop)
      for (const item of fds.slice(index + 1)) await shim.close(item).catch(noop)
      return copy instanceof Error ? copy : new Error('dbus: cannot duplicate received fd')
    }
    copies.push(Number(copy))
  }
  return copies
}
const create_socket = (shim, fd, pointers, options = {}) => {
  const [send_ptr, recv_ptr, poll_ptr, fd_ptr] = pointers
  const fds_enabled = options.fds === true
  let buffer = new Uint8Array(0)
  let pending_fds = []
  let ended = false
  let disposed = false
  let send_chain = Promise.resolve()
  let poll_chain = Promise.resolve()
  const poll_once = async (events) => {
    const bytes = new Uint8Array(POLL_EVENTS)
    const view = new DataView(bytes.buffer)
    view.setInt32(0, fd, true)
    view.setInt16(4, events, true)
    await writeMemory(poll_ptr, bytes)
    if (Number(await shim.poll(poll_ptr, 1, 0).catch(as_zero)) <= 0) return { ready: false, closed: false }
    const out = await readMemory(poll_ptr, POLL_EVENTS)
    const revents = new DataView(out.buffer, out.byteOffset, POLL_EVENTS).getInt16(6, true)
    return { ready: (revents & events) !== 0, closed: (revents & POLL_CLOSED) !== 0 }
  }
  const poll = (events) => {
    const task = poll_chain.then(() => poll_once(events))
    poll_chain = task.then(noop, noop)
    return task
  }
  const wait_writable = async (deadline) => {
    while (Date.now() < deadline) {
      const writable = await poll(POLLOUT)
      if (writable.closed) return 'closed'
      if (writable.ready) return 'writable'
      await sleep_ms(1)
    }
    return 'timeout'
  }
  const write_fds = async (fds) => {
    const raw = new Uint8Array(FD_BYTES).fill(0xff)
    const view = new DataView(raw.buffer)
    for (const [index, value] of fds.entries()) view.setInt32(index * 4, value, true)
    await writeMemory(fd_ptr, raw)
  }
  const send_chunk = async (chunk, deadline, pending) => {
    let written = 0
    while (written < chunk.length) {
      const at = await shim.ptr_offset(send_ptr, written)
      const count = pending.length > 0
        ? await shim.send_fds(fd, at, chunk.length - written, fd_ptr, pending.length).catch(the_error)
        : await shim.send(fd, at, chunk.length - written).catch(the_error)
      if (count instanceof Error) return count
      if (count === 0) return new Error(CLOSED)
      if (count < 0) {
        const errno = await shim.errno().catch(as_minus_one)
        if (errno !== EAGAIN) return await send_error(shim, errno)
        const waited = await wait_writable(deadline)
        if (waited === 'closed') return new Error(CLOSED)
        if (waited !== 'writable') return new Error('dbus: send timed out')
        continue
      }
      written += count
      if (pending.length > 0) pending.length = 0
    }
    return undefined
  }
  const send_bytes = async (bytes, fds = []) => {
    if (disposed) return new Error(CLOSED)
    if (fds.length > MAX_FDS) return new Error(`dbus: at most ${MAX_FDS} fds per message`)
    const deadline = Date.now() + SEND_DEADLINE_MS
    const pending = fds.slice()
    if (pending.length > 0) await write_fds(pending)
    for (let offset = 0; offset < bytes.length; offset += SEND_BYTES) {
      const chunk = bytes.subarray(offset, offset + SEND_BYTES)
      await writeMemory(send_ptr, chunk)
      const failed = await send_chunk(chunk, deadline, pending)
      if (failed instanceof Error) return failed
    }
    return undefined
  }
  const send = (bytes, fds = []) => {
    const task = send_chain.then(() => send_bytes(bytes, fds))
    send_chain = task.then(noop, noop)
    return task
  }
  const recv_one = async () => {
    if (!fds_enabled) return shim.recv(fd, recv_ptr, RECV_BYTES).catch(as_minus_one)
    await writeMemory(fd_ptr, new Uint8Array(FD_BYTES).fill(0xff))
    const got = await shim.recv_fds(fd, recv_ptr, RECV_BYTES, fd_ptr, MAX_FDS).catch(as_minus_one)
    if (got <= 0) return got
    const raw = await read_fd_list(fd_ptr)
    if (raw.length === 0) return got
    const copies = await dup_fds(shim, raw)
    if (copies instanceof Error) return copies
    pending_fds.push(...copies)
    return got
  }
  const pump_readable = async () => {
    if (disposed || ended) return false
    const readable = await poll(POLLIN)
    if (readable.closed && !readable.ready) ended = true
    if (!readable.ready) return false
    let read_any = false
    for (;;) {
      const got = await recv_one()
      if (got instanceof Error) break
      if (got === 0) {
        ended = true
        break
      }
      if (got < 0) break
      buffer = concat_bytes([buffer, await readMemory(recv_ptr, got)])
      read_any = true
      const more = await poll(POLLIN)
      if (!more.ready) {
        if (more.closed) ended = true
        break
      }
    }
    return read_any
  }
  const take = () => {
    const out = buffer
    buffer = new Uint8Array(0)
    return out
  }
  const unread = (bytes) => {
    if (bytes.length > 0) buffer = concat_bytes([bytes, buffer])
  }
  const take_fds = () => {
    const out = pending_fds
    pending_fds = []
    return out
  }
  const close = async () => {
    if (disposed) return
    disposed = true
    await send_chain.catch(noop)
    ended = true
    for (const value of pending_fds) await shim.close(value).catch(noop)
    pending_fds = []
    await recover(shim, fd, [send_ptr, recv_ptr, poll_ptr, fd_ptr])
  }
  return {
    fd,
    get closed() {
      return disposed || ended
    },
    send,
    send_fds: send,
    pump_readable,
    take,
    take_fds,
    unread,
    close,
    close_fd: (value) => shim.close(value),
  }
}
