import { remove } from 'rt:io'
import { unix } from 'rt:net'
import { waitAny } from 'rt:os'
import { notify_socket_path } from './settings.js'
import { ensure_socket_directory } from './activation.js'
import { attempt, the_error } from '../async.js'
export const NOTIFY_MAX_BYTES = 4096, NOTIFY_SOCKET_MODE = 0o600
const READ_EVENTS = 1 | 8 | 16 | 0x2000
const decoder = new TextDecoder()
const bytes_of = (data) => {
  if (data === null || data === undefined) return new Uint8Array(0)
  if (typeof data.retain === 'function') return data.retain()
  if (data instanceof Uint8Array) return data.slice()
  return new Uint8Array(data)
}
export const sanitize_status = (text) => String(text ?? '').replace(/[\r\n]+/g, ' ').slice(0, 1024)
export const parse_notify = (text) => {
  const fields = {}
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.replace(/\r$/, ''), index = line.indexOf('=')
    if (index > 0) fields[line.slice(0, index)] = line.slice(index + 1)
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
export const bind_notify_socket = async (spec = {}, options = {}) => {
  const path = spec.path ?? (spec.roots !== undefined ? notify_socket_path(spec, spec.roots) : null)
  if (typeof path !== 'string' || path === '') return new Error('dominux notify: socket path is required')
  const mode = spec.mode ?? NOTIFY_SOCKET_MODE,
    dir_error = await ensure_socket_directory(path, { ...options, shared: false })
  if (dir_error instanceof Error) return dir_error
  await attempt(() => remove(path))
  const bound = await attempt(() => unix.dgram.bind({ path }, { mode }))
  if (bound instanceof Error) return bound
  return { name: spec.name ?? null, path, mode, owned: true, fd: bound.fd, dgram: bound }
}
export const next_notify = async (socket, options = {}) => {
  const dgram = socket?.dgram ?? null
  if (dgram === null) return null
  const settings = {}
  if (options.timeout !== undefined && options.timeout !== null) {
    settings.timeout = Math.max(0, Math.ceil(Number(options.timeout) || 0))
  }
  if (options.signal !== undefined && options.signal !== null) settings.signal = options.signal
  const message = await attempt(() => dgram.recv(settings))
  if (message instanceof Error || message === null || message === undefined) return message ?? null
  const bytes = bytes_of(message.data)
  return decoder.decode(bytes.subarray(0, options.max_bytes ?? NOTIFY_MAX_BYTES))
}
export const drain_notify = async (socket, options = {}) => {
  const messages = []
  if (socket?.dgram === null || socket?.dgram === undefined) return messages
  for (;;) {
    const text = await next_notify(socket, { ...options, timeout: 0 })
    if (text instanceof Error || text === null) break
    messages.push(text)
  }
  return messages
}
export const poll_notify = async (socket, options = {}) => {
  const fd = typeof socket === 'number' ? socket : socket?.fd
  if (typeof fd !== 'number') return false
  const ms = Number.isFinite(options.timeout_ms) ? Math.max(0, Math.ceil(options.timeout_ms)) : 0
  const ready = await attempt(() =>
    waitAny([{ fd, events: READ_EVENTS }], {
      timeout: ms,
      ...(options.signal ? { signal: options.signal } : {}),
    })
  )
  return !(ready instanceof Error) && Array.isArray(ready) && ready.length > 0
}
export const close_notify_socket = async (socket, options = {}) => {
  if (socket === null || socket === undefined) return null
  if (socket.dgram !== undefined && socket.dgram !== null) await attempt(() => socket.dgram.close())
  else if (typeof socket.fd === 'number') await attempt(() => unix.closeFd(socket.fd))
  if (socket.owned === true && typeof socket.path === 'string') {
    await Promise.resolve().then(() => (options.remove ?? remove)(socket.path)).catch(the_error)
  }
  return null
}
export const create_notify_server = async (spec = {}, options = {}) => {
  const socket = await bind_notify_socket(spec, options)
  if (socket instanceof Error) return socket
  const on_message = options.on_message ?? (() => null)
  let controller = null
  let task = null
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
    if (task !== null || stopped) return
    controller = new AbortController()
    const active = controller
    task = (async () => {
      while (!stopped && !active.signal.aborted) {
        const text = await next_notify(socket, { signal: active.signal, max_bytes: options.max_bytes })
        if (stopped || active.signal.aborted) return
        if (text instanceof Error || text === null) return
        handle(text)
      }
    })()
  }
  const stop = async () => {
    stopped = true
    if (controller !== null) controller.abort()
    const current = task
    task = null
    if (current !== null) await attempt(() => current)
    await close_notify_socket(socket, options)
    return null
  }
  return { socket, path: socket.path, fd: socket.fd, handle, poll, start, stop }
}
