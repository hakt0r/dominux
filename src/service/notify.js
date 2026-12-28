// notify — the sd_notify datagram wire format and the supervisor's per-service
// NOTIFY_SOCKET datagram bind/read path.

import { remove } from 'rt:io'
import { notify_socket_path } from './settings.js'
import { ensure_socket_directory } from './activation.js'
import * as sock from '../backend/sock.js'

export const NOTIFY_MAX_BYTES = 4096
export const NOTIFY_SOCKET_MODE = 0o600

const the_error = (error) => error
const decoder = new TextDecoder()

export const sanitize_status = (text) => String(text ?? '').replace(/[\r\n]+/g, ' ').slice(0, 1024)

export const parse_notify = (text) => {
  const fields = {}
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.replace(/\r$/, '')
    const index = line.indexOf('=')
    if (index <= 0) continue
    fields[line.slice(0, index)] = line.slice(index + 1)
  }
  return fields
}

export const notify_payload = (state = {}) => {
  const lines = []
  if (state.ready === true) lines.push('READY=1')
  if (state.status !== undefined && state.status !== null) lines.push(`STATUS=${sanitize_status(state.status)}`)
  if (state.stopping === true) lines.push('STOPPING=1')
  if (state.watchdog === true) lines.push('WATCHDOG=1')
  if (state.mainPid !== undefined && state.mainPid !== null) lines.push(`MAINPID=${state.mainPid}`)
  return lines.join('\n')
}

export const encode_notify = notify_payload

export const notify_path_of = (spec, roots) =>
  typeof spec?.path === 'string' && spec.path !== '' ? spec.path : notify_socket_path(spec, roots)

export const bind_notify_socket = async (spec = {}, options = {}) => {
  const path = spec.path ?? (spec.roots !== undefined ? notify_socket_path(spec, spec.roots) : null)
  if (typeof path !== 'string' || path === '') return new Error('dominux notify: socket path is required')
  const mode = spec.mode ?? NOTIFY_SOCKET_MODE
  const dir_error = await ensure_socket_directory(path, { ...options, shared: false })
  if (dir_error instanceof Error) return dir_error
  const fd = await sock.socket_dgram_unix(options.sock_options ?? {})
  if (fd instanceof Error) return fd
  const bound = await sock.bind_dgram_unix(fd, path, mode, options.sock_options ?? {})
  if (bound instanceof Error) {
    await sock.close(fd, options.sock_options ?? {})
    return bound
  }
  return { name: spec.name ?? null, path, mode, owned: true, fd }
}

export const create_notify_socket = bind_notify_socket

export const read_notify_datagram = async (fd, options = {}) => {
  const result = await sock.recv_chunk(typeof fd === 'number' ? fd : fd?.fd, options.max_bytes ?? NOTIFY_MAX_BYTES, options.sock_options ?? {})
  if (result instanceof Error) return result
  if (result === null) return null
  if (result.eof) return ''
  return decoder.decode(result.bytes)
}

export const drain_notify = async (socket, options = {}) => {
  const messages = []
  const fd = typeof socket === 'number' ? socket : socket?.fd
  for (;;) {
    const text = await read_notify_datagram(fd, options)
    if (text instanceof Error || text === null) break
    messages.push(text)
  }
  return messages
}

export const poll_notify = async (socket, options = {}) => {
  const fd = typeof socket === 'number' ? socket : socket?.fd
  if (typeof fd !== 'number') return false
  const ready = await sock.poll_ready(fd, sock.POLLIN, 0, options.sock_options ?? {})
  return ready === true
}

export const close_notify_socket = async (socket, options = {}) => {
  if (socket === null || socket === undefined) return null
  if (typeof socket.fd === 'number') await sock.close(socket.fd, options.sock_options ?? {})
  if (socket.owned === true && typeof socket.path === 'string') {
    await Promise.resolve().then(() => (options.remove ?? remove)(socket.path)).catch(the_error)
  }
  return null
}

export const create_notify_server = async (spec = {}, options = {}) => {
  const socket = await bind_notify_socket(spec, options)
  if (socket instanceof Error) return socket
  const poll_ms = options.poll_ms ?? 20
  const on_message = options.on_message ?? (() => null)
  let timer = null
  let stopped = false

  const handle = (text) => {
    const fields = parse_notify(text)
    on_message(fields, text)
    return fields
  }

  const poll = async () => {
    const messages = await drain_notify(socket, options)
    for (const text of messages) handle(text)
    return messages
  }

  const start = () => {
    if (timer !== null || stopped) return
    const tick = async () => {
      timer = null
      if (stopped) return
      await poll()
      if (!stopped) timer = setTimeout(tick, poll_ms)
    }
    timer = setTimeout(tick, poll_ms)
  }

  const stop = async () => {
    stopped = true
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    await close_notify_socket(socket, options)
    return null
  }

  return { socket, path: socket.path, fd: socket.fd, handle, poll, start, stop }
}
