import { readMemory, writeMemory } from 'rt:ffi'
import { load_shim } from '../backend/shim.js'
import { parse_address } from './address.js'

const SEND_BYTES = 1 << 20
const RECV_BYTES = 1 << 16
const FD_BYTES = 64
const MAX_FDS = 16
const POLL_EVENTS = 8
const POLLIN = 1
const POLLOUT = 4
const SEND_DEADLINE_MS = 5000
const CLOSED = 'dbus: the bus closed the connection'

const the_error = (error) => error
const the_noop = () => {}

export const concat_bytes = (parts) => {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

export const sleep_ms = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const recover = async (shim, fd, pointers) => {
  for (const pointer of pointers) if (pointer !== null) await shim.free(pointer).catch(the_noop)
  if (fd !== null) await shim.close(fd).catch(the_noop)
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

export const open_socket = async (address, options = {}) => {
  const endpoint = typeof address === 'string' ? parse_address(address) : address
  if (endpoint instanceof Error) return endpoint
  if (!endpoint || endpoint.transport !== 'unix') return new Error('dbus: only unix sockets are supported')
  if (typeof endpoint.path !== 'string') return new Error('dbus: only filesystem unix sockets are supported by the client')
  const shim = options.shim ?? (await load_shim().catch(the_error))
  if (shim instanceof Error) return shim
  const fd = await shim.connect_unix(endpoint.path).catch(the_error)
  if (fd instanceof Error) return fd
  if (fd < 0) return connect_error(shim, endpoint.path)
  const pointers = await allocate(shim)
  if (pointers instanceof Error) return pointers
  await shim.set_nonblock(fd).catch(the_noop)
  return create_socket(shim, fd, pointers, options)
}

const connect_error = async (shim, path) => {
  const errno = await shim.errno().catch(() => -1)
  const reason = errno < 0 ? 'connect failed' : await shim.strerror(errno).catch(() => `errno ${errno}`)
  return new Error(`dbus: connect ${path} failed: ${reason}`)
}

const blank_fds = () => new Uint8Array(FD_BYTES).fill(0xff)

const read_fd_list = async (shim, fd_ptr) => {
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
    await shim.close(value).catch(the_noop)
    if (copy instanceof Error || Number(copy) < 0) {
      for (const item of copies) await shim.close(item).catch(the_noop)
      for (const item of fds.slice(index + 1)) await shim.close(item).catch(the_noop)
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

  const poll = async (events) => {
    const bytes = new Uint8Array(POLL_EVENTS)
    const view = new DataView(bytes.buffer)
    view.setInt32(0, fd, true)
    view.setInt16(4, events, true)
    await writeMemory(poll_ptr, bytes)
    const ready = await shim.poll(poll_ptr, 1, 0).catch(() => 0)
    return ready > 0
  }

  const wait_writable = async (deadline) => {
    while (Date.now() < deadline) {
      if (await poll(POLLOUT)) return true
      await sleep_ms(1)
    }
    return false
  }

  const write_fds = async (fds) => {
    const raw = new Uint8Array(FD_BYTES).fill(0xff)
    const view = new DataView(raw.buffer)
    for (const [index, value] of fds.entries()) view.setInt32(index * 4, value, true)
    await writeMemory(fd_ptr, raw)
  }

  const send_bytes = async (bytes, fds = []) => {
    if (disposed) return new Error(CLOSED)
    if (fds.length > MAX_FDS) return new Error(`dbus: at most ${MAX_FDS} fds per message`)
    const deadline = Date.now() + SEND_DEADLINE_MS
    let offset = 0
    let pending = fds.slice()
    if (pending.length > 0) await write_fds(pending)
    while (offset < bytes.length) {
      const chunk = bytes.subarray(offset, offset + SEND_BYTES)
      await writeMemory(send_ptr, chunk)
      let written = 0
      while (written < chunk.length) {
        const at = await shim.ptr_offset(send_ptr, written)
        const count = pending.length > 0
          ? await shim.send_fds(fd, at, chunk.length - written, fd_ptr, pending.length).catch(the_error)
          : await shim.send(fd, at, chunk.length - written).catch(the_error)
        if (count instanceof Error) return count
        if (count === 0) return new Error(CLOSED)
        if (count < 0) {
          if (!await wait_writable(deadline)) return new Error('dbus: send timed out')
          continue
        }
        written += count
        if (pending.length > 0) pending = []
      }
      offset += chunk.length
    }
    return undefined
  }

  // One send buffer serves every message, so concurrent callers must queue:
  // two interleaved writes would corrupt both frames on the wire.
  const send = (bytes, fds = []) => {
    const task = send_chain.then(() => send_bytes(bytes, fds))
    send_chain = task.then(the_noop, the_noop)
    return task
  }

  const recv_one = async () => {
    if (!fds_enabled) return shim.recv(fd, recv_ptr, RECV_BYTES).catch(() => -1)
    await writeMemory(fd_ptr, blank_fds())
    const got = await shim.recv_fds(fd, recv_ptr, RECV_BYTES, fd_ptr, MAX_FDS).catch(() => -1)
    if (got <= 0) return got
    const raw = await read_fd_list(shim, fd_ptr)
    if (raw.length === 0) return got
    const copies = await dup_fds(shim, raw)
    if (copies instanceof Error) return copies
    pending_fds.push(...copies)
    return got
  }

  const pump_readable = async () => {
    if (disposed || ended) return false
    if (!await poll(POLLIN)) return false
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
      if (!await poll(POLLIN)) break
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
    await send_chain.catch(the_noop)
    ended = true
    for (const value of pending_fds) await shim.close(value).catch(the_noop)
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
