import { unix } from 'rt:net'
import { attempt, noop, the_error } from '../async.js'
import { failure, handle_control_op } from './control_ops.js'
import { parse_json } from './errors.js'
const encoder = new TextEncoder()
const CHUNK_BYTES = 8192
const is_timeout = (error) => error?.name === 'TimeoutError' || error?.code === 'ETIMEDOUT'
const is_abort = (error) => error?.name === 'AbortError' || error?.code === 'ABORT_ERR'
const timeout_error = () => {
  const error = new Error('audio: control request timed out')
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
const connect_error = (error) => {
  if (is_timeout(error)) return new Error('audio: control request timed out')
  if (is_abort(error)) return new Error('audio: control connection closed')
  return normalize_error(error)
}
const bytes_of = (data) => {
  if (data === null || data === undefined) return new Uint8Array(0)
  if (typeof data.retain === 'function') return data.retain()
  if (data instanceof Uint8Array) return data.slice()
  return new Uint8Array(data)
}
const close_received_fds = (connection, fds) => {
  if (typeof connection.closeFd !== 'function') return
  for (const fd of Array.isArray(fds) ? fds : []) {
    if (!Number.isInteger(fd) || fd < 0) continue
    Promise.resolve().then(() => connection.closeFd(fd)).catch(noop)
  }
}
const legacy_connection = (fd, options) => ({
  fd,
  sendmsg: (bytes) => {
    if (typeof options.send !== 'function') return Promise.resolve(new Error('audio: control connection closed'))
    return Promise.resolve().then(() => options.send(fd, bytes))
  },
  recvmsg: async ({ timeout } = {}) => {
    if (typeof options.poll === 'function') {
      const wait_ms = Number.isFinite(timeout) ? Math.max(0, Math.ceil(Number(timeout))) : undefined
      const ready = await Promise.resolve().then(() => options.poll(fd, wait_ms)).catch(the_error)
      if (ready instanceof Error) throw ready
      if (ready !== true) throw timeout_error()
    }
    if (typeof options.recv !== 'function') throw new Error('audio: control connection closed')
    const chunk = await Promise.resolve().then(() => options.recv(fd, CHUNK_BYTES)).catch(the_error)
    if (chunk instanceof Error) throw chunk
    if (chunk === null || chunk === undefined) throw timeout_error()
    if (chunk.eof === true) return null
    return { data: chunk.bytes ?? new Uint8Array(0), fds: [] }
  },
  close: () => Promise.resolve().then(() => (typeof options.close === 'function' ? options.close(fd) : null)),
  closeFd: null,
})
const socket_connection = (fd, sock) => ({
  fd,
  sendmsg: (bytes, fds, settings) => Promise.resolve().then(() => sock.sendmsg(bytes, fds, settings)),
  recvmsg: (settings) => Promise.resolve().then(() => sock.recvmsg(settings)),
  close: () => Promise.resolve().then(() => sock.close()),
  closeFd: typeof sock.closeFd === 'function' ? (fd) => sock.closeFd(fd) : null,
})
export const handle_control = async (service, request) => {
  if (request === null || typeof request !== 'object' || Array.isArray(request)) {
    return failure('audio: control request must be an object')
  }
  return handle_control_op(service, request, request.op ?? request.command)
}
const parse_control_line = (line) => {
  if (typeof line !== 'string') return new Error('audio: control line must be a string')
  const text = line.trim()
  if (text === '') return new Error('audio: empty control line')
  const parsed = parse_json(text)
  if (parsed instanceof Error) return new Error(`audio: invalid control JSON: ${parsed.message}`)
  return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
    ? parsed
    : new Error('audio: control request must be an object')
}
export const handle_control_line = async (service, line) => {
  const parsed = parse_control_line(line)
  if (parsed instanceof Error) return JSON.stringify({ ok: false, error: parsed.message })
  return JSON.stringify(await handle_control(service, parsed))
}
export const control_socket_path = (runtime) => {
  if (typeof runtime !== 'string' || runtime === '') return new Error('audio: runtime directory is required')
  const root = runtime.replace(/\/+$/, '')
  return root === '' ? '/audio/control' : `${root}/audio/control`
}
const parse_response_line = (line) => {
  const parsed = parse_json(line)
  return parsed instanceof Error ? new Error(`audio: invalid control response JSON: ${parsed.message}`) : parsed
}
const read_response_line = async (buffer, connection, decoder, remaining_ms) => {
  const deadline = Date.now() + remaining_ms
  for (;;) {
    const cut = buffer.text.indexOf('\n')
    if (cut >= 0) {
      const line = buffer.text.slice(0, cut).replace(/\r$/, '')
      buffer.text = buffer.text.slice(cut + 1)
      return parse_response_line(line)
    }
    const left = deadline - Date.now()
    if (left <= 0) return new Error('audio: control request timed out')
    const message = await attempt(() =>
      connection.recvmsg({ timeout: Math.max(1, Math.ceil(left)) })
    )
    if (message instanceof Error) {
      if (is_timeout(message)) return new Error('audio: control request timed out')
      if (is_abort(message)) return new Error('audio: control connection closed')
      return normalize_error(message)
    }
    if (message === null || message === undefined) return new Error('audio: control connection closed')
    close_received_fds(connection, message.fds)
    const bytes = bytes_of(message.data)
    if (bytes.length === 0) {
      if (!Array.isArray(message.fds) || message.fds.length === 0) {
        return new Error('audio: control connection closed')
      }
      continue
    }
    buffer.text += decoder.decode(bytes, { stream: true })
  }
}
const write_all = async (connection, bytes, timeout_ms) => {
  let offset = 0
  const deadline = Date.now() + timeout_ms
  while (offset < bytes.length) {
    const left = deadline - Date.now()
    const settings = { timeout: left > 0 ? Math.max(1, Math.ceil(left)) : 1 }
    const sent = await attempt(() => connection.sendmsg(bytes.subarray(offset), [], settings))
    if (sent instanceof Error) {
      if (is_timeout(sent)) return new Error('audio: control request timed out')
      if (is_abort(sent)) return new Error('audio: control connection closed')
      return normalize_error(sent)
    }
    const count = Number(sent)
    if (!(count > 0)) return new Error('audio: control connection closed')
    offset += count
    if (offset < bytes.length && left <= 0) return new Error('audio: control request timed out')
  }
  return null
}
const open_connection = async (path, options) => {
  if (typeof options.connect_unix === 'function') {
    const made = await attempt(() => options.connect_unix(path))
    if (made instanceof Error) return connect_error(made)
    if (made === null || made === undefined) return new Error('audio: control connection failed')
    if (typeof made === 'object' && typeof made.sendmsg === 'function' &&
      typeof made.recvmsg === 'function') {
      const fd = Number.isInteger(made.fd) ? made.fd : null
      return socket_connection(fd, made)
    }
    return legacy_connection(made, options)
  }
  const adapter = options.unix ?? unix
  const connect = typeof options.connect === 'function' ? options.connect : adapter.connect.bind(adapter)
  const made = await attempt(() => connect({ path }))
  if (made instanceof Error) return connect_error(made)
  if (made === null || made === undefined) return new Error('audio: control connection failed')
  if (typeof made.sendmsg !== 'function' || typeof made.recvmsg !== 'function') {
    return new Error('audio: control connection failed')
  }
  const fd = Number.isInteger(made.fd) ? made.fd : null
  return socket_connection(fd, made)
}
export const create_control_client = async (options = {}) => {
  const path = options.path
  if (typeof path !== 'string' || path === '') return new Error('audio: control socket path is required')
  const timeout_ms = Number.isInteger(options.timeout_ms) ? options.timeout_ms : 30000
  const connection = await open_connection(path, options)
  if (connection instanceof Error) return connection
  const buffer = { text: '' }
  const decoder = new TextDecoder()
  let closed = false
  let chain = Promise.resolve()
  const send_request = async (input, request_options = {}) => {
    if (closed) return new Error('audio: control client is closed')
    const request = typeof input === 'string' ? { op: input } : (input ?? {})
    const sent = await write_all(connection, encoder.encode(`${JSON.stringify(request)}\n`), timeout_ms)
    if (sent instanceof Error) return sent
    return read_response_line(buffer, connection, decoder, request_options.timeout_ms ?? timeout_ms)
  }
  const request = (input, request_options = {}) => {
    const task = chain.then(() => send_request(input, request_options))
    chain = task.then(noop, noop)
    return task
  }
  const close = async () => {
    if (closed) return null
    closed = true
    await chain
    await attempt(() => connection.close())
    return null
  }
  const op = (name, request_options) => request({ op: name }, request_options)
  return {
    path,
    fd: connection.fd,
    request,
    close,
    snapshot: (o) => op('snapshot', o),
    levels: (o) => op('levels', o),
    devices: (o) => op('devices', o),
    status: (o) => op('status', o),
    set_default: (name, source = false, o) => request({ op: 'set_default', name, source: source === true }, o),
  }
}
export const request_control = async (path, request, options = {}) => {
  const client = await create_control_client({ ...options, path })
  if (client instanceof Error) return client
  const response = await client.request(request, options)
  await client.close()
  return response
}
