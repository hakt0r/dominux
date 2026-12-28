// connection — the client half of the framed Unix socket transport and the
// small connection helpers shared with the server.

import { stat } from 'rt:io'
import { load_backend } from '../../backend/mesh.js'
import { create_frame_decoder, encode_frame } from './protocol.js'

export const POLL_READ = 1
export const POLL_WRITE = 4
export const READ_MAX = 65536
export const WAIT_MS = 2
const CONNECT_TIMEOUT_MS = 2000

const the_error = (error) => error
const noop = () => {}
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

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

const normalize_connection = (ops, made) => {
  if (made instanceof Error || made === null || made === undefined) {
    return made ?? new Error('tray ipc: connect failed')
  }
  if (typeof made === 'number') return make_real_connection(ops, made)
  if (made.fd !== undefined && typeof made.send !== 'function') return make_real_connection(ops, made.fd)
  if (typeof made.send === 'function' && typeof made.recv === 'function') {
    const raw_recv = made.recv
    const raw_wait = made.wait ?? made.poll
    return {
      fd: made.fd ?? null,
      send: (bytes) => Promise.resolve().then(() => made.send(bytes)),
      recv: (max) => Promise.resolve().then(() => raw_recv(max)).then((chunk) => {
        if (chunk !== null && typeof chunk === 'object' && chunk.bytes !== undefined) {
          return chunk.eof === true ? new Uint8Array(0) : chunk.bytes
        }
        return chunk
      }),
      wait: (events, timeout_ms) => typeof raw_wait === 'function'
        ? Promise.resolve().then(() => raw_wait(events, timeout_ms)).then((value) => (value === true ? events : Number(value) || 0))
        : Promise.resolve(events),
      close: () => Promise.resolve().then(() => made.close()),
    }
  }
  return new Error('tray ipc: injected connect returned an unsupported connection')
}

export const connect_ipc = async (options = {}) => {
  const path = typeof options.path === 'string' ? options.path : ''
  if (path === '') return new Error('tray ipc: control socket path is not configured')
  if (typeof options.connect === 'function') {
    const made = await Promise.resolve().then(() => options.connect(path)).catch(the_error)
    const ops = options.ops ?? (typeof made === 'number' ? await load_backend().catch(the_error) : null)
    return normalize_connection(ops instanceof Error ? null : ops, made)
  }
  const ops = options.ops ?? await load_backend().catch(the_error)
  if (ops instanceof Error) return ops
  const info = await Promise.resolve().then(() => stat(path)).catch(the_error)
  if (info instanceof Error) return new Error(`tray ipc: cannot connect to ${path}: ${info.message}`)
  const fd = await Promise.resolve()
    .then(() => ops.connect_unix({ path, timeout_ms: CONNECT_TIMEOUT_MS }))
    .catch(the_error)
  if (fd instanceof Error) return fd
  if (!Number.isInteger(fd) || fd < 0) return new Error('tray ipc: connect failed')
  if (typeof ops.set_nonblock === 'function') await ops.set_nonblock(fd).catch(noop)
  return make_real_connection(ops, fd)
}

const read_chunk = async (connection) => {
  const ready = await connection.wait(POLL_READ, 0).catch(the_error)
  if (ready instanceof Error) return ready
  if ((Number(ready) || 0) === 0) return null
  const chunk = await connection.recv(READ_MAX).catch(the_error)
  if (chunk instanceof Error) return chunk
  if (chunk === null || chunk === undefined) return null
  const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(0)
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
    const made = await connect_ipc({ path, connect: options.connect, ops })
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
    const deadline = Date.now() + 2000
    while (offset < bytes.length) {
      const sent = await connection.send(bytes.subarray(offset)).catch(the_error)
      if (sent instanceof Error) return sent
      if (sent === null || sent === undefined) {
        if (Date.now() > deadline) return new Error('tray ipc: write timed out')
        await connection.wait(POLL_WRITE, WAIT_MS).catch(noop)
        continue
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
    if (bytes instanceof Error) return bytes
    return write_bytes(bytes)
  }

  const read_frames = async (limit = 32) => {
    const frames = []
    for (let round = 0; round < limit; round += 1) {
      if (connection === null) return { frames, eof: true, error: null }
      const chunk = await read_chunk(connection)
      if (chunk === null) break
      if (chunk instanceof Error) {
        last_error = chunk
        await close()
        return { frames, eof: false, error: chunk }
      }
      if (chunk === 'eof') {
        await close()
        return { frames, eof: true, error: null }
      }
      const decoded = decoder.push(chunk)
      frames.push(...decoded.frames)
      if (decoded.error !== null) {
        last_error = decoded.error
        await close()
        return { frames, eof: false, error: decoded.error }
      }
    }
    return { frames, eof: false, error: null }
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
    const frame = { v: 1, ...message, seq: id }
    const sent = await send(frame)
    if (sent instanceof Error) return sent
    const deadline = Date.now() + timeout_ms
    for (;;) {
      const drained = await read_frames()
      for (const entry of drained.frames) {
        const payload = entry.message
        if (entry.kind === 'json' && payload.type === 'reply' && payload.seq === id) {
          if (payload.ok === false) return new Error(payload.error ?? 'tray ipc: request failed')
          return payload
        }
        if (on_frame !== null) await Promise.resolve().then(() => on_frame(entry)).catch(noop)
        else pending.push(entry)
      }
      if (drained.error instanceof Error) return drained.error
      if (drained.eof) return new Error('tray ipc: connection closed before reply')
      if (Date.now() >= deadline) return new Error('tray ipc: request timed out')
      await sleep(1)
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
