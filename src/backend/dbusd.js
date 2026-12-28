import { readMemory, writeMemory } from 'rt:ffi'
import { remove, stat } from 'rt:io'
import * as sock from './sock.js'
import { load_shim } from './shim.js'
import { noop } from '../dbusd/util.js'

const EMPTY = new Uint8Array(0)
const SEND_CHUNK = 65536
const DEFAULT_MAX_FDS = 16
const FD_MODE_MASK = 0o170000
const FD_MODE_SOCKET = 0o140000
const the_error = (error) => error
const the_null = () => null

const sock_options_of = (options) => (options.shim ? { shim: options.shim } : {})

const shim_of = async (sock_options) => {
  if (sock_options.shim) return sock_options.shim
  const shim = await load_shim().catch(the_error)
  return shim
}

const fd_failure = async (shim, operation) => {
  const errno = await Promise.resolve().then(() => shim.errno()).catch(() => -1)
  const reason = await Promise.resolve().then(() => shim.strerror(errno)).catch(() => `errno ${errno}`)
  const error = new Error(`dominux dbusd: ${operation} failed: ${reason}`)
  error.errno = errno
  return error
}

const read_fd_array = async (block, max_fds) => {
  if (max_fds <= 0) return []
  const bytes = await readMemory(block, max_fds * 4)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const fds = []
  for (let index = 0; index < max_fds; index += 1) {
    const fd = view.getInt32(index * 4, true)
    if (fd >= 0) fds.push(fd)
  }
  return fds
}

const close_raw_fds = async (shim, fds) => {
  for (const fd of fds) await Promise.resolve().then(() => shim.close(fd)).catch(noop)
}

const make_cloexec_fds = async (shim, fds) => {
  const copies = []
  for (const fd of fds) {
    const copy = await Promise.resolve().then(() => shim.dup(fd)).catch(the_error)
    if (copy instanceof Error || Number(copy) < 0) {
      await close_raw_fds(shim, fds)
      await close_raw_fds(shim, copies)
      return copy instanceof Error ? copy : await fd_failure(shim, 'dup received fd')
    }
    copies.push(Number(copy))
  }
  await close_raw_fds(shim, fds)
  return copies
}

const recv_chunk_fds = async (fd, max_bytes, max_fds, sock_options) => {
  const shim = await shim_of(sock_options)
  if (shim instanceof Error) return shim
  const data_block = await Promise.resolve().then(() => shim.alloc(max_bytes)).catch(the_error)
  if (data_block instanceof Error) return data_block
  const fd_block = await Promise.resolve().then(() => shim.alloc(Math.max(4, max_fds * 4))).catch(the_error)
  if (fd_block instanceof Error) {
    await Promise.resolve().then(() => shim.free(data_block)).catch(noop)
    return fd_block
  }
  try {
    const blank = new Uint8Array(Math.max(4, max_fds * 4)).fill(0xff)
    await writeMemory(fd_block, blank)
    const rc = await Promise.resolve()
      .then(() => shim.recv_fds(fd, data_block, max_bytes, fd_block, max_fds))
      .catch(the_error)
    if (rc instanceof Error) {
      await close_raw_fds(shim, await read_fd_array(fd_block, max_fds).catch(() => []))
      return rc
    }
    const got = Number(rc)
    if (got < 0) {
      await close_raw_fds(shim, await read_fd_array(fd_block, max_fds).catch(() => []))
      const errno = await Promise.resolve().then(() => shim.errno()).catch(() => -1)
      if (errno === sock.ERRNO.EAGAIN) return null
      return await fd_failure(shim, 'recvmsg')
    }
    const raw_fds = await read_fd_array(fd_block, max_fds)
    if (got === 0) {
      await close_raw_fds(shim, raw_fds)
      return { eof: true, bytes: EMPTY, fds: [] }
    }
    const bytes = await readMemory(data_block, got)
    const fds = await make_cloexec_fds(shim, raw_fds)
    if (fds instanceof Error) return fds
    return { eof: false, bytes, fds }
  } finally {
    await Promise.resolve().then(() => shim.free(data_block)).catch(noop)
    await Promise.resolve().then(() => shim.free(fd_block)).catch(noop)
  }
}

const send_fds_bytes = async (fd, bytes, fds, sock_options) => {
  const shim = await shim_of(sock_options)
  if (shim instanceof Error) return shim
  const data_block = await Promise.resolve().then(() => shim.alloc(bytes.length)).catch(the_error)
  if (data_block instanceof Error) return data_block
  const fd_block = await Promise.resolve().then(() => shim.alloc(Math.max(4, fds.length * 4))).catch(the_error)
  if (fd_block instanceof Error) {
    await Promise.resolve().then(() => shim.free(data_block)).catch(noop)
    return fd_block
  }
  try {
    await writeMemory(data_block, bytes)
    const raw = new Uint8Array(Math.max(4, fds.length * 4))
    const view = new DataView(raw.buffer)
    for (const [index, value] of fds.entries()) view.setInt32(index * 4, value, true)
    await writeMemory(fd_block, raw)
    const rc = await Promise.resolve()
      .then(() => shim.send_fds(fd, data_block, bytes.length, fd_block, fds.length))
      .catch(the_error)
    if (rc instanceof Error) return rc
    if (Number(rc) < 0) return await fd_failure(shim, 'sendmsg')
    return Number(rc)
  } finally {
    await Promise.resolve().then(() => shim.free(data_block)).catch(noop)
    await Promise.resolve().then(() => shim.free(fd_block)).catch(noop)
  }
}

const connection_transport = async (fd, sock_options, max_fds) => {
  const nonblock = await sock.set_nonblock(fd, sock_options)
  if (nonblock instanceof Error) return nonblock
  let closed = false
  const transport = {
    get closed() {
      return closed
    },
    poll: () => {
      if (closed) return false
      return sock.poll_ready(fd, sock.POLLIN, 0, sock_options)
    },
    read: async () => {
      if (closed) return null
      const chunk = await recv_chunk_fds(fd, sock.CHUNK_BYTES, max_fds, sock_options)
      if (chunk instanceof Error) return chunk
      if (chunk === null) return EMPTY
      if (chunk.eof) return null
      return chunk.fds.length > 0 ? { bytes: chunk.bytes, fds: chunk.fds } : chunk.bytes
    },
    write: async (bytes, fds = []) => {
      if (closed) return new Error('dominux dbusd: connection is closed')
      const chunk = bytes.length > SEND_CHUNK ? bytes.subarray(0, SEND_CHUNK) : bytes
      const sent = fds.length > 0
        ? await send_fds_bytes(fd, chunk, fds, sock_options)
        : await sock.send_bytes(fd, chunk, sock_options)
      if (sent instanceof Error) {
        if (sent.errno === sock.ERRNO.EAGAIN) return 0
        return sent
      }
      return sent
    },
    close_fd: (target) => sock.close(target, sock_options),
    peer_cred: async () => {
      if (closed) return new Error('dominux dbusd: connection is closed')
      const cred = await sock.peer_cred(fd, sock_options)
      if (cred instanceof Error) return new Error(`dominux dbusd: peer credentials unavailable: ${cred.message}`)
      return cred
    },
    close: async () => {
      if (closed) return
      closed = true
      await sock.close(fd, sock_options)
    },
  }
  return transport
}

const is_socket_info = (info) => (Number(info?.mode ?? 0) & FD_MODE_MASK) === FD_MODE_SOCKET

const probe_existing_path = async (path, sock_options) => {
  const info = await Promise.resolve().then(() => stat(path)).catch(the_null)
  if (info === null || info === undefined) return null
  if (!is_socket_info(info)) return new Error(`dominux dbusd: ${path} exists and is not a socket`)
  const fd = await sock.connect_unix(path, sock_options)
  if (!(fd instanceof Error) && typeof fd === 'number' && fd >= 0) {
    await sock.close(fd, sock_options)
    const error = new Error(`dominux dbusd: ${path} is owned by another process`)
    error.errno = sock.ERRNO.EADDRINUSE
    error.code = 'socket-live'
    return error
  }
  const stale = fd instanceof Error &&
    (fd.errno === sock.ERRNO.ECONNREFUSED || fd.code === 'ECONNREFUSED' ||
      fd.errno === sock.ERRNO.ENOENT || fd.code === 'ENOENT')
  if (!stale) return fd instanceof Error ? fd : new Error(`dominux dbusd: ${path} is not usable`)
  await remove(path).catch(noop)
  return null
}

export const open_bus_transport = async (options = {}) => {
  const sock_options = sock_options_of(options)
  const inherited = Number.isInteger(options.fd) && options.fd >= 0
  let fd = inherited ? options.fd : null
  let owned_path = null
  if (!inherited) {
    if (typeof options.path !== 'string' || options.path === '') {
      return new Error('dominux dbusd: a listener fd or unix socket path is required')
    }
    const occupied = await probe_existing_path(options.path, sock_options)
    if (occupied instanceof Error) return occupied
    const created = await sock.socket_unix(sock_options)
    if (created instanceof Error) return created
    const mode = options.mode ?? 0o600
    const bound = await sock.bind_unix(created, options.path, mode, sock_options)
    if (bound instanceof Error) {
      await sock.close(created, sock_options)
      return bound
    }
    const listening = await sock.listen_unix(created, options.backlog ?? sock.BACKLOG, sock_options)
    if (listening instanceof Error) {
      await sock.close(created, sock_options)
      await remove(options.path).catch(noop)
      return listening
    }
    fd = created
    owned_path = options.path
  }
  const nonblock = await sock.set_nonblock(fd, sock_options)
  if (nonblock instanceof Error) {
    await sock.close(fd, sock_options)
    if (owned_path !== null) await remove(owned_path).catch(noop)
    return nonblock
  }
  const max_fds = Number.isInteger(options.max_unix_fds) && options.max_unix_fds >= 0
    ? options.max_unix_fds
    : DEFAULT_MAX_FDS
  let closed = false
  return {
    fd,
    path: options.path ?? null,
    get closed() {
      return closed
    },
    poll: () => {
      if (closed) return false
      return sock.poll_ready(fd, sock.POLLIN, 0, sock_options)
    },
    accept: async () => {
      if (closed) return new Error('dominux dbusd: listener is closed')
      const accepted = await sock.accept_unix(fd, sock_options)
      if (accepted instanceof Error || accepted === null) return accepted
      const transport = await connection_transport(accepted, sock_options, max_fds)
      if (transport instanceof Error) {
        await sock.close(accepted, sock_options)
        return transport
      }
      return transport
    },
    close_fd: (target) => sock.close(target, sock_options),
    close: async () => {
      if (closed) return
      closed = true
      await sock.close(fd, sock_options)
      if (owned_path !== null) await remove(owned_path).catch(noop)
    },
  }
}
