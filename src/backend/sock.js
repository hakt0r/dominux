import { unix } from 'rt:net'
import { kill, uid, waitAny } from 'rt:os'
import { Command, signalNumber } from 'rt:process'
import { attempt, the_error } from '../async.js'

export const POLLIN = 1, POLLOUT = 4, POLLERR = 8, POLLHUP = 16, BACKLOG = 64, CHUNK_BYTES = 65536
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
const SEND_TIMEOUT_MS = 5
const WRITE_EVENTS = POLLOUT | POLLERR | POLLHUP | 0x2000
const WRITE_FD_ERRNO = Object.freeze({
  ENOENT: ERRNO.ENOENT,
  ECONNREFUSED: ERRNO.ECONNREFUSED,
  EACCES: ERRNO.EACCES,
  EPERM: ERRNO.EPERM,
  EADDRINUSE: ERRNO.EADDRINUSE,
  EAGAIN: ERRNO.EAGAIN,
  EWOULDBLOCK: ERRNO.EAGAIN,
  EINTR: ERRNO.EINTR,
})
const encoder = new TextEncoder()
let abstract_counter = 0
const streams = new Map()
const listeners = new Map()

const normalise_error = (error) => {
  if (!(error instanceof Error)) return new Error(String(error ?? 'dominux sock: failed'))
  if (Number.isInteger(error.errno)) return error
  const code = typeof error.code === 'string' ? error.code : ''
  const errno = WRITE_FD_ERRNO[code]
  if (errno !== undefined) error.errno = errno
  return error
}
const is_ready_error = (error) =>
  error?.name === 'TimeoutError' || error?.name === 'TimedOut' || error?.code === 'ETIMEDOUT' ||
  error?.code === 'EAGAIN' || error?.code === 'WouldBlock' ||
  error?.name === 'WouldBlock' || error?.name === 'TryRecvError'
const socket_of = (fd) => streams.get(fd) ?? null
const remember_stream = (socket) => {
  if (Number.isInteger(socket?.fd) && socket.fd >= 0) streams.set(socket.fd, socket)
  return socket?.fd ?? -1
}
const remove_stream = (fd) => {
  const socket = streams.get(fd)
  if (socket !== undefined) streams.delete(fd)
  return socket ?? null
}
export const connect_unix = async (path, options = {}) => {
  const made = await attempt(() => unix.connect({ path }))
  if (made instanceof Error) return normalise_error(made)
  return remember_stream(made)
}
export const close = async (fd, options = {}) => {
  if (fd == null || fd < 0) return null
  const socket = remove_stream(fd)
  if (socket !== null) {
    await attempt(() => socket.close())
    return null
  }
  const listener = listeners.get(fd) ?? null
  if (listener !== null) {
    listeners.delete(fd)
    await attempt(() => listener.close())
    return null
  }
  await attempt(() => unix.closeFd(fd))
  return null
}
export const accept_unix = async (fd, options = {}) => {
  let listener = listeners.get(fd) ?? null
  if (listener === null) {
    const adopted = await attempt(() => unix.listen({ fd }, { backlog: BACKLOG }))
    if (adopted instanceof Error) return normalise_error(adopted)
    listener = adopted
    listeners.set(fd, listener)
  }
  const socket = await attempt(() => listener.accept({ timeout: 0 }))
  if (socket instanceof Error) return normalise_error(socket)
  if (socket === null || socket === undefined) return null
  return remember_stream(socket)
}
export const peer_cred = async (fd, options = {}) => {
  const socket = socket_of(fd)
  if (socket === null) return new Error('dominux sock: unknown peer descriptor')
  const cred = await attempt(() => socket.peerCred())
  return cred instanceof Error ? normalise_error(cred) : cred
}
export const poll_ready = async (fd, events = POLLIN, timeout_ms = 0, options = {}) => {
  if (fd == null || fd < 0) return false
  const mask = Number(events) | POLLERR | POLLHUP | 0x2000
  const ms = Math.max(0, Math.ceil(Number(timeout_ms) || 0))
  const ready = await attempt(() => waitAny([{ fd, events: mask }], { timeout: ms }))
  if (ready instanceof Error) return normalise_error(ready)
  if (!Array.isArray(ready)) return false
  return ready.some((entry) => (entry.events & mask) !== 0)
}
export const recv_chunk = async (fd, max_bytes = CHUNK_BYTES, options = {}) => {
  const socket = socket_of(fd)
  if (socket === null) return new Error('dominux sock: unknown connection descriptor')
  const timeout = Number.isFinite(options.timeout_ms) ? Math.max(0, Math.ceil(options.timeout_ms)) : 0
  const message = await attempt(() => socket.recvmsg({ timeout }))
  if (message instanceof Error) {
    return is_ready_error(message) ? null : normalise_error(message)
  }
  if (message === null || message === undefined) return { eof: true, bytes: new Uint8Array(0) }
  const bytes = typeof message.data?.retain === 'function'
    ? message.data.retain()
    : message.data instanceof Uint8Array
    ? message.data.slice()
    : new Uint8Array(message.data ?? 0)
  return { eof: false, bytes: bytes.subarray(0, Math.max(0, max_bytes)), fds: message.fds ?? [] }
}
export const send_bytes = async (fd, bytes, options = {}) => {
  if (bytes.length === 0) return 0
  const socket = socket_of(fd)
  if (socket === null) return new Error('dominux sock: unknown connection descriptor')
  const result = await attempt(() => socket.sendmsg(bytes, [], { timeout: SEND_TIMEOUT_MS }))
  if (result instanceof Error) {
    if (is_ready_error(result)) {
      const ready = new Error('dominux sock: send would block')
      ready.errno = ERRNO.EAGAIN
      ready.code = 'EAGAIN'
      return ready
    }
    return normalise_error(result)
  }
  return Number(result)
}
export const send_all = async (fd, bytes, options = {}) => {
  let offset = 0
  const deadline = Date.now() + (options.timeout_ms ?? 5000)
  while (offset < bytes.length) {
    const left = deadline - Date.now()
    if (left <= 0) {
      const timeout = new Error('dominux sock: send timed out')
      timeout.code = 'ETIMEDOUT'
      return timeout
    }
    const sent = await send_bytes(fd, bytes.subarray(offset), options)
    if (sent instanceof Error) {
      if (sent.errno !== ERRNO.EAGAIN) return sent
      const ready = await attempt(() =>
        waitAny([{ fd, events: WRITE_EVENTS }], { timeout: Math.max(1, Math.ceil(left)) })
      )
      if (ready instanceof Error) return normalise_error(ready)
      if (!Array.isArray(ready) || ready.length === 0) {
        const timeout = new Error('dominux sock: send timed out')
        timeout.code = 'ETIMEDOUT'
        return timeout
      }
      continue
    }
    if (!(sent > 0)) return new Error('dominux sock: send wrote zero bytes')
    offset += sent
  }
  return offset
}
export const send_dgram = async (path, data, options = {}) => {
  abstract_counter += 1
  const sender = await attempt(() =>
    unix.dgram.bind({ abstract: `dominux-send-${Date.now()}-${abstract_counter}` })
  )
  if (sender instanceof Error) return normalise_error(sender)
  const bytes = typeof data === 'string' ? encoder.encode(data) : data
  const sent = await attempt(() => sender.send(bytes, { path }, { timeout: options.timeout_ms ?? 5000 }))
  await attempt(() => sender.close())
  return sent instanceof Error ? normalise_error(sent) : Number(sent)
}
export const getuid = async () => uid()
export const kill_pid = async (pid, signal = 'SIGTERM', options = {}) => {
  try {
    signalNumber(signal)
    kill(pid, signal)
    return null
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error))
  }
}
export const spawn_activated = async (spec, options = {}) => {
  const argv = Array.isArray(spec?.argv) ? spec.argv.map(String) : []
  if (argv.length === 0) return new Error('dominux sock: spawn needs argv')
  const env_source = spec?.env !== null && typeof spec?.env === 'object' ? spec.env : {}
  const env = Object.fromEntries(
    Object.entries(env_source).filter(([, value]) => value !== null && value !== undefined).map((
      [key, value],
    ) => [key, String(value)]),
  )
  const fds = Array.isArray(spec?.fds) ? spec.fds.map(Number).filter((fd) => Number.isInteger(fd) && fd >= 0) : []
  const output_mode = options.piped === false ? 'null' : 'piped'
  const command_options = {
    args: argv.slice(1),
    cwd: typeof spec?.cwd === 'string' && spec.cwd !== '' ? spec.cwd : null,
    env,
    clearEnv: false,
    stdin: 'null',
    stdout: output_mode,
    stderr: output_mode,
  }
  if (fds.length > 0) command_options.fds = fds
  const child = await attempt(() => new Command(argv[0], command_options).spawn())
  return child instanceof Error ? child : child
}
export { the_error }
