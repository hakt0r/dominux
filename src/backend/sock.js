// sock — the shim wrappers for unix stream/datagram sockets, peer credentials,
// activation fd handoff and the fd-mapped worker spawn. Every failure is an
// Error value carrying the errno; nothing here throws across the boundary.

import { readMemory, writeMemory } from 'rt:ffi'
import { signalName, signalNumber } from 'rt:process'
import { load_shim } from './shim.js'

export const POLLIN = 1
export const POLLOUT = 4
export const POLLERR = 8
export const POLLHUP = 16
export const POLLNVAL = 32
export const BACKLOG = 64
export const CHUNK_BYTES = 65536

export const ERRNO = Object.freeze({
  EPERM: 1,
  ENOENT: 2,
  EINTR: 4,
  EIO: 5,
  ECHILD: 10,
  EAGAIN: 11,
  EACCES: 13,
  EINVAL: 22,
  ENAMETOOLONG: 36,
  EMSGSIZE: 90,
  EADDRINUSE: 98,
  ENOTCONN: 107,
  ECONNREFUSED: 111,
})

const the_error = (error) => error
const noop = () => {}
const encoder = new TextEncoder()
const decoder = new TextDecoder()
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const who = (errno) => Object.keys(ERRNO).find((key) => ERRNO[key] === errno) ?? `errno ${errno}`

const shim_of = async (options = {}) => {
  const shim = options.shim ?? await load_shim().catch(the_error)
  return shim instanceof Error ? shim : shim
}

const fail = async (shim, operation) => {
  const errno = await Promise.resolve().then(() => shim.errno()).catch(() => -1)
  const reason = await Promise.resolve().then(() => shim.strerror(errno)).catch(() => who(errno))
  const error = new Error(`dominux sock: ${operation} failed: ${reason} (${who(errno)})`)
  error.errno = errno
  error.code = errno === ERRNO.ECONNREFUSED ? 'ECONNREFUSED' : (Object.keys(ERRNO).find((key) => ERRNO[key] === errno) ?? null)
  return error
}

const checked_fd = async (shim, promise, operation) => {
  const value = await Promise.resolve().then(() => promise()).catch(the_error)
  if (value instanceof Error) return value
  return Number(value) < 0 ? fail(shim, operation) : Number(value)
}

const checked_rc = async (shim, promise, operation) => {
  const value = await Promise.resolve().then(() => promise()).catch(the_error)
  if (value instanceof Error) return value
  return Number(value) < 0 ? fail(shim, operation) : null
}

export const socket_unix = async (options = {}) => {
  const shim = await shim_of(options)
  if (shim instanceof Error) return shim
  return checked_fd(shim, () => shim.socket_unix(), 'socket')
}

export const socket_dgram_unix = async (options = {}) => {
  const shim = await shim_of(options)
  if (shim instanceof Error) return shim
  return checked_fd(shim, () => shim.socket_dgram_unix(), 'datagram socket')
}

export const bind_unix = async (fd, path, mode, options = {}) => {
  const shim = await shim_of(options)
  if (shim instanceof Error) return shim
  return checked_rc(shim, () => shim.bind_unix(fd, path, mode), `bind ${path}`)
}

export const bind_dgram_unix = async (fd, path, mode, options = {}) => {
  const shim = await shim_of(options)
  if (shim instanceof Error) return shim
  return checked_rc(shim, () => shim.bind_dgram_unix(fd, path, mode), `bind datagram ${path}`)
}

export const listen_unix = async (fd, backlog, options = {}) => {
  const shim = await shim_of(options)
  if (shim instanceof Error) return shim
  return checked_rc(shim, () => shim.listen(fd, backlog ?? BACKLOG), 'listen')
}

export const accept_unix = async (fd, options = {}) => {
  const shim = await shim_of(options)
  if (shim instanceof Error) return shim
  const value = await Promise.resolve().then(() => shim.accept(fd)).catch(the_error)
  if (value instanceof Error) return value
  const accepted = Number(value)
  if (accepted >= 0) return accepted
  const errno = await Promise.resolve().then(() => shim.errno()).catch(() => -1)
  if (errno === ERRNO.EAGAIN) return null
  return fail(shim, 'accept')
}

export const peercred = (fd, options = {}) => peer_cred(fd, options)
export const dgram_socket = (options = {}) => socket_dgram_unix(options)
export const bind_dgram = (fd, path, mode, options = {}) => bind_dgram_unix(fd, path, mode, options)

export const connect_unix = async (path, options = {}) => {
  const shim = await shim_of(options)
  if (shim instanceof Error) return shim
  return checked_fd(shim, () => shim.connect_unix(path), `connect ${path}`)
}

export const close = async (fd, options = {}) => {
  if (fd === null || fd === undefined || fd < 0) return null
  const shim = await shim_of(options)
  if (shim instanceof Error) return shim
  return Promise.resolve().then(() => shim.close(fd)).then(noop, the_error)
}

export const set_nonblock = async (fd, options = {}) => {
  const shim = await shim_of(options)
  if (shim instanceof Error) return shim
  return checked_rc(shim, () => shim.set_nonblock(fd), 'set_nonblock')
}

export const set_timeout = async (fd, ms, options = {}) => {
  const shim = await shim_of(options)
  if (shim instanceof Error) return shim
  return checked_rc(shim, () => shim.set_timeout(fd, ms), 'set_timeout')
}

export const dup3 = async (oldfd, newfd, options = {}) => {
  const shim = await shim_of(options)
  if (shim instanceof Error) return shim
  return checked_rc(shim, () => shim.dup3(oldfd, newfd), `dup3 ${oldfd}->${newfd}`)
}

export const getuid = async (options = {}) => {
  const shim = await shim_of(options)
  if (shim instanceof Error) return shim
  return checked_fd(shim, () => shim.getuid(), 'getuid')
}

export const peer_cred = async (fd, options = {}) => {
  const shim = await shim_of(options)
  if (shim instanceof Error) return shim
  const block = await shim.alloc(12).catch(the_error)
  if (block instanceof Error) return block
  try {
    const pid_ptr = await shim.ptr_offset(block, 0)
    const uid_ptr = await shim.ptr_offset(block, 4)
    const gid_ptr = await shim.ptr_offset(block, 8)
    const rc = await Promise.resolve().then(() => shim.peer_cred(fd, pid_ptr, uid_ptr, gid_ptr)).catch(the_error)
    if (rc instanceof Error) return rc
    if (Number(rc) < 0) return await fail(shim, 'peer_cred')
    const bytes = await readMemory(block, 12)
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    return { pid: view.getInt32(0, true), uid: view.getUint32(4, true), gid: view.getUint32(8, true) }
  } finally {
    await shim.free(block).catch(noop)
  }
}

export const poll_mask = async (fd, events, timeout_ms, options = {}) => {
  const shim = await shim_of(options)
  if (shim instanceof Error) return shim
  const block = await shim.alloc(8).catch(the_error)
  if (block instanceof Error) return block
  try {
    const bytes = new Uint8Array(8)
    const view = new DataView(bytes.buffer)
    view.setInt32(0, fd, true)
    view.setInt16(4, events, true)
    await writeMemory(block, bytes)
    const rc = await Promise.resolve().then(() => shim.poll(block, 1, timeout_ms ?? 0)).catch(the_error)
    if (rc instanceof Error) return rc
    if (Number(rc) < 0) return await fail(shim, 'poll')
    if (Number(rc) === 0) return { ready: false, revents: 0 }
    const out = await readMemory(block, 8)
    return { ready: true, revents: new DataView(out.buffer, out.byteOffset, out.byteLength).getInt16(6, true) }
  } finally {
    await shim.free(block).catch(noop)
  }
}

export const poll_ready = async (fd, events = POLLIN, timeout_ms = 0, options = {}) => {
  const result = await poll_mask(fd, events, timeout_ms, options)
  return result instanceof Error ? result : result.ready
}

export const recv_chunk = async (fd, max_bytes = CHUNK_BYTES, options = {}) => {
  const shim = await shim_of(options)
  if (shim instanceof Error) return shim
  const block = await shim.alloc(max_bytes).catch(the_error)
  if (block instanceof Error) return block
  try {
    const rc = await Promise.resolve().then(() => shim.read(fd, block, max_bytes)).catch(the_error)
    if (rc instanceof Error) return rc
    const got = Number(rc)
    if (got === 0) return { eof: true, bytes: new Uint8Array(0) }
    if (got < 0) {
      const errno = await Promise.resolve().then(() => shim.errno()).catch(() => -1)
      if (errno === ERRNO.EAGAIN) return null
      return await fail(shim, 'recv')
    }
    return { eof: false, bytes: await readMemory(block, got) }
  } finally {
    await shim.free(block).catch(noop)
  }
}

export const send_bytes = async (fd, bytes, options = {}) => {
  if (bytes.length === 0) return 0
  const shim = await shim_of(options)
  if (shim instanceof Error) return shim
  const block = await shim.alloc(bytes.length).catch(the_error)
  if (block instanceof Error) return block
  try {
    await writeMemory(block, bytes)
    const rc = await Promise.resolve().then(() => shim.send(fd, block, bytes.length)).catch(the_error)
    if (rc instanceof Error) return rc
    if (Number(rc) < 0) return await fail(shim, 'send')
    return Number(rc)
  } finally {
    await shim.free(block).catch(noop)
  }
}

export const send_all = async (fd, bytes, options = {}) => {
  const shim = await shim_of(options)
  if (shim instanceof Error) return shim
  let offset = 0
  const deadline = Date.now() + (options.timeout_ms ?? 5000)
  while (offset < bytes.length) {
    const sent = await send_bytes(fd, bytes.subarray(offset), options)
    if (sent instanceof Error) {
      if (sent.errno !== ERRNO.EAGAIN) return sent
      if (Date.now() >= deadline) {
        const timeout = new Error('dominux sock: send timed out')
        timeout.code = 'timeout'
        return timeout
      }
      await sleep(2)
      continue
    }
    if (sent === 0) return new Error('dominux sock: send wrote zero bytes')
    offset += sent
  }
  return offset
}

export const send_dgram = async (path, data, options = {}) => {
  const shim = await shim_of(options)
  if (shim instanceof Error) return shim
  const fd = await socket_dgram_unix({ shim })
  if (fd instanceof Error) return fd
  const bytes = typeof data === 'string' ? encoder.encode(data) : data
  const block = await shim.alloc(Math.max(1, bytes.length)).catch(the_error)
  if (block instanceof Error) {
    await close(fd, { shim })
    return block
  }
  try {
    if (bytes.length > 0) await writeMemory(block, bytes)
    const sent = await Promise.resolve().then(() => shim.send_dgram_unix(fd, path, block, bytes.length)).catch(the_error)
    if (sent instanceof Error) return sent
    if (Number(sent) < 0) return await fail(shim, `sendto ${path}`)
    return Number(sent)
  } finally {
    await shim.free(block).catch(noop)
    await close(fd, { shim })
  }
}

export const kill_pid = async (pid, signal = 'SIGTERM', options = {}) => {
  const shim = await shim_of(options)
  if (shim instanceof Error) return shim
  let number = signal
  try {
    number = signalNumber(signal)
  } catch (error) {
    return error
  }
  return checked_rc(shim, () => shim.kill(pid, number), `kill ${pid}`)
}

export const wait_status = async (pid, options = {}) => {
  const shim = await shim_of(options)
  if (shim instanceof Error) return shim
  const block = await shim.alloc(8).catch(the_error)
  if (block instanceof Error) return block
  try {
    const code_ptr = await shim.ptr_offset(block, 0)
    const signal_ptr = await shim.ptr_offset(block, 4)
    const rc = await Promise.resolve().then(() => shim.wait_status(pid, code_ptr, signal_ptr)).catch(the_error)
    if (rc instanceof Error) return rc
    if (Number(rc) < 0) return await fail(shim, `waitpid ${pid}`)
    if (Number(rc) === 0) return { state: 'running' }
    const bytes = await readMemory(block, 8)
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const raw_code = view.getInt32(0, true)
    const raw_signal = view.getInt32(4, true)
    if (raw_signal > 0) return { state: 'exited', code: null, signal: signalName(raw_signal), success: false }
    return { state: 'exited', code: raw_code >= 0 ? raw_code : null, signal: null, success: raw_code === 0 }
  } finally {
    await shim.free(block).catch(noop)
  }
}

export const open_pipe = (fd, options = {}) => {
  let closed = false
  let buffer = ''

  const close_pipe = async () => {
    if (closed) return null
    closed = true
    return close(fd, options)
  }

  const lines = async function* () {
    while (!closed) {
      const ready = await poll_ready(fd, POLLIN, 0, options)
      if (ready instanceof Error) {
        closed = true
        return
      }
      if (ready !== true) {
        await sleep(10)
        continue
      }
      const chunk = await recv_chunk(fd, 8192, options)
      if (chunk instanceof Error) {
        closed = true
        return
      }
      if (chunk === null) {
        await sleep(5)
        continue
      }
      if (chunk.eof) {
        const tail = buffer + decoder.decode()
        if (tail !== '') yield tail
        await close_pipe()
        return
      }
      buffer += decoder.decode(chunk.bytes, { stream: true })
      let index = buffer.indexOf('\n')
      while (index >= 0) {
        yield buffer.slice(0, index)
        buffer = buffer.slice(index + 1)
        index = buffer.indexOf('\n')
      }
    }
  }

  return { fd, lines, close: close_pipe }
}

const as_blob = async (shim, text) => {
  const bytes = encoder.encode(text)
  const block = await shim.alloc(Math.max(1, bytes.length)).catch(the_error)
  if (block instanceof Error) return block
  if (bytes.length > 0) await writeMemory(block, bytes)
  return block
}

const create_child = (shim, pid, stdout_fd, stderr_fd) => {
  const readable_of = (fd) => (fd < 0 ? null : open_pipe(fd, { shim }))
  const stdout = readable_of(stdout_fd)
  const stderr = readable_of(stderr_fd)
  let resolved = false
  const status = new Promise((resolve) => {
    const finish = (value) => {
      if (resolved) return
      resolved = true
      resolve(value)
    }
    const step = async () => {
      if (resolved) return
      const result = await wait_status(pid, { shim })
      if (result instanceof Error) {
        finish({ code: null, signal: null, success: false })
        return
      }
      if (result.state === 'exited') {
        finish({ code: result.code, signal: result.signal, success: result.success })
        return
      }
      setTimeout(step, 10)
    }
    setTimeout(step, 0)
  })
  return {
    pid,
    stdout,
    stderr,
    status,
    kill: (signal = 'SIGTERM') => kill_pid(pid, signal, { shim }),
  }
}

export const spawn_activated = async (spec, options = {}) => {
  const shim = await shim_of(options)
  if (shim instanceof Error) return shim
  const argv = Array.isArray(spec?.argv) ? spec.argv.map(String) : []
  if (argv.length === 0) return new Error('dominux sock: spawn needs argv')
  const env = spec?.env !== null && typeof spec?.env === 'object' ? spec.env : {}
  const env_entries = Object.entries(env).filter(([, value]) => value !== undefined && value !== null)
  const fds = Array.isArray(spec?.fds) ? spec.fds.map(Number) : []
  const argv_block = await as_blob(shim, `${argv.join('\0')}\0`)
  if (argv_block instanceof Error) return argv_block
  const env_text = env_entries.map(([key, value]) => `${key}=${String(value)}`).join('\0')
  const env_block = await as_blob(shim, env_entries.length === 0 ? '' : `${env_text}\0`)
  const fd_block = await shim.alloc(Math.max(4, fds.length * 4)).catch(the_error)
  const out_block = await shim.alloc(12).catch(the_error)
  if (env_block instanceof Error || fd_block instanceof Error || out_block instanceof Error) {
    const failed = [env_block, fd_block, out_block].find((item) => item instanceof Error)
    await shim.free(argv_block).catch(noop)
    if (!(env_block instanceof Error)) await shim.free(env_block).catch(noop)
    if (!(fd_block instanceof Error)) await shim.free(fd_block).catch(noop)
    if (!(out_block instanceof Error)) await shim.free(out_block).catch(noop)
    return failed
  }
  try {
    const fd_bytes = new Uint8Array(Math.max(4, fds.length * 4))
    const fd_view = new DataView(fd_bytes.buffer)
    for (const [index, fd] of fds.entries()) fd_view.setInt32(index * 4, fd, true)
    await writeMemory(fd_block, fd_bytes)
    const pid_ptr = await shim.ptr_offset(out_block, 0)
    const out_ptr = await shim.ptr_offset(out_block, 4)
    const err_ptr = await shim.ptr_offset(out_block, 8)
    const cwd = typeof spec?.cwd === 'string' ? spec.cwd : ''
    const rc = await Promise.resolve().then(() => shim.spawn_activated(
      argv_block, argv.length, env_block, env_entries.length, cwd, fd_block, fds.length,
      pid_ptr, out_ptr, err_ptr,
    )).catch(the_error)
    if (rc instanceof Error) return rc
    if (Number(rc) < 0) return await fail(shim, `spawn ${argv[0]}`)
    const bytes = await readMemory(out_block, 12)
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    return create_child(shim, view.getInt32(0, true), view.getInt32(4, true), view.getInt32(8, true))
  } finally {
    await shim.free(argv_block).catch(noop)
    await shim.free(env_block).catch(noop)
    await shim.free(fd_block).catch(noop)
    await shim.free(out_block).catch(noop)
  }
}
