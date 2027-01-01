import { unix } from 'rt:net'
import { FD, waitAny } from 'rt:os'
import { stat } from 'rt:io'
import { noop, the_error } from '../../async.js'
import { create_frame_decoder, encode_frame } from './protocol.js'
export const POLL_READ = 1
export const POLL_WRITE = 4
export const READ_MAX = 65536
const READ_EVENTS = FD.READABLE | FD.ERROR | FD.HANGUP | FD.PEER_HANGUP
const SEND_TIMEOUT_MS = 2000
const is_timeout = (error) =>
  error?.name === 'TimeoutError' || error?.name === 'TimedOut' || error?.code === 'ETIMEDOUT'
const is_abort = (error) => error?.name === 'AbortError' || error?.code === 'ABORT_ERR'
const timeout_error = () => {
  const error = new Error('tray ipc: operation timed out')
  error.name = 'TimeoutError'
  error.code = 'ETIMEDOUT'
  return error
}
const normalize_error = (error) => {
  if (error instanceof Error) {
    const code = typeof error.code === 'string' ? error.code : ''
    if (code === '' || error.message.includes(code)) return error
    const wrapped = new Error(`${error.message} (${code})`)
    wrapped.name = error.name
    wrapped.code = error.code
    return wrapped
  }
  const message = typeof error?.message === 'string' ? error.message : String(error ?? 'unknown error')
  const wrapped = new Error(message)
  if (typeof error?.name === 'string') wrapped.name = error.name
  if (error?.code !== undefined) wrapped.code = error.code
  return wrapped
}
const bytes_of = (data) => {
  if (data === null || data === undefined) return new Uint8Array(0)
  if (typeof data.retain === 'function') return data.retain()
  if (data instanceof Uint8Array) return data.slice()
  return new Uint8Array(data)
}
export const wait_ready = async (ops, fd, events) => {
  if (typeof ops?.wait !== 'function') return 0
  const revents = await Promise.resolve().then(() => ops.wait(fd, events, 0)).catch(the_error)
  return revents instanceof Error ? 0 : Number(revents) || 0
}
export const make_real_connection = (ops, fd) => ({
  fd,
  send: (bytes) => Promise.resolve().then(() => ops.send(fd, bytes)),
  recv: (max) => Promise.resolve().then(() => ops.recv(fd, max)),
  wait: (events, timeout_ms) => Promise.resolve().then(() => ops.wait(fd, events, timeout_ms)),
  close: () => Promise.resolve().then(() => ops.close(fd)),
})
const release_fds = (close_fd, fds) => {
  if (close_fd === null) return
  for (const fd of Array.isArray(fds) ? fds : []) {
    if (!Number.isInteger(fd) || fd < 0) continue
    try {
      const result = close_fd(fd)
      if (result && typeof result.catch === 'function') result.catch(noop)
    } catch {
      noop()
    }
  }
}
const socket_connection = (sock, adapter) => {
  const close_fd = typeof sock.closeFd === 'function'
    ? sock.closeFd.bind(sock)
    : typeof adapter?.closeFd === 'function'
    ? adapter.closeFd.bind(adapter)
    : null
  return {
    fd: Number.isInteger(sock.fd) ? sock.fd : null,
    send: async (bytes, timeout_ms) => {
      const settings = timeout_ms === undefined ? {} : { timeout: Math.max(1, Math.ceil(timeout_ms)) }
      const sent = await Promise.resolve().then(() => sock.sendmsg(bytes, [], settings))
      if (sent instanceof Error) throw sent
      return Number(sent)
    },
    recv: async (timeout_ms) => {
      const settings = timeout_ms === undefined ? {} : { timeout: Math.max(0, Math.ceil(timeout_ms)) }
      if (timeout_ms === 0 && Number.isInteger(sock.fd) && sock.fd >= 0) {
        const ready = await Promise.resolve()
          .then(() => waitAny([{ fd: sock.fd, events: READ_EVENTS }], { timeout: 0 }))
          .catch(the_error)
        if (ready instanceof Error) throw ready
        if (!Array.isArray(ready) || ready.length === 0) throw timeout_error()
      }
      const message = await Promise.resolve().then(() => sock.recvmsg(settings))
      if (message instanceof Error) throw message
      if (message === null || message === undefined) return null
      release_fds(close_fd, message.fds)
      const bytes = bytes_of(message.data)
      return bytes.length === 0 ? null : bytes
    },
    close: () => Promise.resolve().then(() => sock.close()),
  }
}
const legacy_connection = (connection) => ({
  fd: connection.fd ?? null,
  send: async (bytes, timeout_ms) => {
    const first = await Promise.resolve().then(() => connection.send(bytes))
    if (first instanceof Error) throw first
    if (first !== null && first !== undefined) return Number(first)
    if (typeof connection.wait !== 'function') throw new Error('tray ipc: socket write made no progress')
    const wait_ms = timeout_ms === undefined ? SEND_TIMEOUT_MS : Math.max(0, Math.ceil(timeout_ms))
    const ready = await Promise.resolve().then(() => connection.wait(POLL_WRITE, wait_ms))
    if (ready instanceof Error) throw ready
    if ((Number(ready) || 0) === 0) throw timeout_error()
    const second = await Promise.resolve().then(() => connection.send(bytes))
    if (second instanceof Error) throw second
    if (second === null || second === undefined || !(Number(second) > 0)) {
      throw new Error('tray ipc: socket write made no progress')
    }
    return Number(second)
  },
  recv: async (timeout_ms) => {
    if (typeof connection.wait === 'function') {
      const wait_ms = timeout_ms === undefined ? undefined : Math.max(0, Math.ceil(timeout_ms))
      const ready = await Promise.resolve().then(() => connection.wait(POLL_READ, wait_ms))
      if (ready instanceof Error) throw ready
      if ((Number(ready) || 0) === 0) throw timeout_error()
    }
    const chunk = await Promise.resolve().then(() => connection.recv(READ_MAX))
    if (chunk instanceof Error) throw chunk
    if (chunk === null || chunk === undefined) throw timeout_error()
    if (chunk instanceof Uint8Array) return chunk.length === 0 ? null : chunk
    if (chunk.eof === true) return null
    const bytes = chunk.bytes instanceof Uint8Array ? chunk.bytes : new Uint8Array(0)
    return bytes.length === 0 ? null : bytes
  },
  close: () => Promise.resolve().then(() => connection.close()),
})
const normalize_connection = (ops, made, adapter = null) => {
  if (made instanceof Error || made === null || made === undefined) {
    return made ?? new Error('tray ipc: connect failed')
  }
  const raw_fd = typeof made === 'number' ||
    (typeof made === 'object' && made.fd !== undefined && typeof made.send !== 'function' &&
      typeof made.sendmsg !== 'function')
  if (raw_fd) {
    if (ops === null || ops === undefined || typeof ops.wait !== 'function') {
      return new Error('tray ipc: connect returned a raw descriptor without socket ops')
    }
    const fd = typeof made === 'number' ? made : made.fd
    if (!Number.isInteger(fd) || fd < 0) return new Error('tray ipc: connect failed')
    return legacy_connection(make_real_connection(ops, fd))
  }
  if (typeof made.sendmsg === 'function' && typeof made.recvmsg === 'function') {
    return socket_connection(made, adapter)
  }
  if (typeof made.send === 'function' && typeof made.recv === 'function') return legacy_connection(made)
  return new Error('tray ipc: injected connect returned an unsupported connection')
}
const connect_failure = (path, error) => {
  if (is_timeout(error)) return new Error(`tray ipc: connect ${path} timed out`)
  if (is_abort(error)) return new Error(`tray ipc: connect ${path} was cancelled`)
  const normalized = normalize_error(error)
  const failure = new Error(`tray ipc: cannot connect to ${path}: ${normalized.message}`)
  if (normalized.code !== undefined) failure.code = normalized.code
  return failure
}
export const connect_ipc = async (options = {}) => {
  const path = typeof options.path === 'string' ? options.path : ''
  if (path === '') return new Error('tray ipc: control socket path is not configured')
  const adapter = options.unix ?? unix
  if (typeof options.connect === 'function') {
    const made = await Promise.resolve().then(() => options.connect(path)).catch(the_error)
    if (made instanceof Error) return normalize_error(made)
    if (made === null || made === undefined) return new Error('tray ipc: connect failed')
    return normalize_connection(options.ops ?? null, made, adapter)
  }
  const info = await Promise.resolve().then(() => stat(path)).catch(the_error)
  if (info instanceof Error) return connect_failure(path, info)
  const connect = typeof options.connect_socket === 'function' ? options.connect_socket : adapter.connect.bind(adapter)
  const made = await Promise.resolve().then(() => connect({ path })).catch(the_error)
  if (made instanceof Error) return connect_failure(path, made)
  if (made === null || made === undefined) return new Error('tray ipc: connect failed')
  return normalize_connection(options.ops ?? null, made, adapter)
}
const read_chunk = async (connection, timeout_ms) => {
  const outcome = await Promise.resolve().then(() => connection.recv(timeout_ms)).catch(the_error)
  if (outcome instanceof Error) {
    if (is_timeout(outcome)) return 'timeout'
    if (is_abort(outcome)) return new Error('tray ipc: connection closed')
    return normalize_error(outcome)
  }
  if (outcome === null || outcome === undefined) return 'eof'
  const bytes = outcome instanceof Uint8Array ? outcome : new Uint8Array(outcome)
  return bytes.length === 0 ? 'eof' : bytes
}
export const create_ipc_client = (options = {}) => {
  const path = typeof options.path === 'string' ? options.path : ''
  const ops = options.ops ?? null
  let connection = null
  let decoder = create_frame_decoder()
  let seq = 0
  let closed = false
  let last_error = null
  let pending = []
  const connected = () => connection !== null && !closed
  const open = async () => {
    if (connected()) return null
    closed = false
    last_error = null
    pending = []
    const made = await connect_ipc({ path, connect: options.connect, ops, unix: options.unix })
    if (made instanceof Error) {
      last_error = made
      return made
    }
    connection = made
    decoder = create_frame_decoder()
    return null
  }
  const close = async () => {
    const current = connection
    connection = null
    if (current !== null) await current.close().catch(noop)
    return null
  }
  const write_bytes = async (bytes) => {
    if (connection === null) return new Error('tray ipc: connection is closed')
    let offset = 0
    const deadline = Date.now() + SEND_TIMEOUT_MS
    while (offset < bytes.length) {
      const left = deadline - Date.now()
      if (left <= 0) return new Error('tray ipc: write timed out')
      const sent = await Promise.resolve().then(() =>
        connection.send(bytes.subarray(offset), Math.max(1, Math.ceil(left)))
      ).catch(the_error)
      if (sent instanceof Error) {
        if (is_timeout(sent)) return new Error('tray ipc: write timed out')
        if (is_abort(sent)) return new Error('tray ipc: connection is closed')
        return normalize_error(sent)
      }
      const count = Number(sent)
      if (!Number.isFinite(count) || count <= 0) return new Error('tray ipc: socket write made no progress')
      offset += count
    }
    return null
  }
  const send = async (message, payload = null) => {
    if (connection === null) {
      const failure = await open()
      if (failure instanceof Error) return failure
    }
    const bytes = encode_frame(message, payload)
    return bytes instanceof Error ? bytes : write_bytes(bytes)
  }
  const drain_frames = async (limit = 32, wait_ms = 0) => {
    const frames = []
    let timed_out = false
    for (let round = 0; round < limit; round += 1) {
      if (connection === null) return { frames, eof: true, error: null, timed_out: false }
      const chunk = await read_chunk(connection, wait_ms)
      if (chunk === 'timeout') {
        if (round === 0) timed_out = true
        break
      }
      if (chunk instanceof Error) {
        last_error = chunk
        await close()
        return { frames, eof: false, error: chunk, timed_out: false }
      }
      if (chunk === 'eof') {
        await close()
        return { frames, eof: true, error: null, timed_out: false }
      }
      const decoded = decoder.push(chunk)
      frames.push(...decoded.frames)
      if (decoded.error !== null) {
        last_error = decoded.error
        await close()
        return { frames, eof: false, error: decoded.error, timed_out: false }
      }
      if (decoder.pending() === 0) break
    }
    return { frames, eof: false, error: null, timed_out }
  }
  const read_frames = async (limit = 32, wait_ms = 0) => {
    const { frames, eof, error } = await drain_frames(limit, wait_ms)
    return { frames, eof, error }
  }
  const poll = async (on_frame = null) => {
    const result = await read_frames()
    const frames = [...pending, ...result.frames]
    pending = []
    if (typeof on_frame === 'function') {
      for (const frame of frames) await Promise.resolve().then(() => on_frame(frame)).catch(noop)
    }
    return { ...result, frames }
  }
  const request = async (message, request_options = {}) => {
    const timeout_ms = Number.isFinite(request_options.timeout_ms) ? request_options.timeout_ms : 2000
    const on_frame = typeof request_options.on_frame === 'function' ? request_options.on_frame : null
    seq += 1
    const id = message.seq ?? seq
    const sent = await send({ v: 1, ...message, seq: id })
    if (sent instanceof Error) return sent
    const deadline = Date.now() + timeout_ms
    for (;;) {
      const left = deadline - Date.now()
      const drained = await drain_frames(32, left > 0 ? Math.max(1, Math.ceil(left)) : 0)
      for (const entry of drained.frames) {
        const payload = entry.message
        if (entry.kind === 'json' && payload.type === 'reply' && payload.seq === id) {
          return payload.ok === false ? new Error(payload.error ?? 'tray ipc: request failed') : payload
        }
        if (on_frame !== null) await Promise.resolve().then(() => on_frame(entry)).catch(noop)
        else pending.push(entry)
      }
      if (drained.error instanceof Error) return drained.error
      if (drained.eof) return new Error('tray ipc: connection closed before reply')
      if (drained.timed_out || Date.now() >= deadline) return new Error('tray ipc: request timed out')
    }
  }
  return {
    path,
    get seq() {
      return seq
    },
    get last_error() {
      return last_error
    },
    connected,
    open,
    send,
    poll,
    read_frames,
    request,
    close,
  }
}
