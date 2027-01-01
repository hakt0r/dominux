import { chmod, mkdir, readFile, remove, stat } from 'rt:io'
import { unix } from 'rt:net'
import { waitAny } from 'rt:os'
import { socket_path } from './settings.js'
import { as_true, attempt, the_error } from '../async.js'

export const SOCKET_TYPE_MASK = 0o170000, SOCKET_TYPE = 0o140000, DEFAULT_BACKLOG = 64
const SHARED_DIR_MODE = 0o755, PRIVATE_DIR_MODE = 0o700
const READ_EVENTS = 1 | 8 | 16 | 0x2000
const ERRNO = Object.freeze({ EPERM: 1, ENOENT: 2, EACCES: 13, EADDRINUSE: 98, ECONNREFUSED: 111 })
const CODE_ERRNO = Object.freeze({
  EPERM: ERRNO.EPERM,
  ENOENT: ERRNO.ENOENT,
  EACCES: ERRNO.EACCES,
  EADDRINUSE: ERRNO.EADDRINUSE,
  ECONNREFUSED: ERRNO.ECONNREFUSED,
})
const has = (value) => value !== undefined && value !== null && value !== ''
const errno_of = (error) => {
  if (Number.isInteger(error?.errno)) return error.errno
  const code = typeof error?.code === 'string' ? error.code : ''
  return CODE_ERRNO[code] ?? null
}
const is_permission = (error) => {
  const errno = errno_of(error)
  return errno === ERRNO.EACCES || errno === ERRNO.EPERM || error?.code === 'EACCES' || error?.code === 'EPERM'
}
const is_connection_refused = (error) =>
  errno_of(error) === ERRNO.ECONNREFUSED || error?.code === 'ECONNREFUSED'
const is_absent = (error) => errno_of(error) === ERRNO.ENOENT || error?.code === 'ENOENT'
const self_pid = async (options = {}) => {
  const text = await attempt(() => readFile('/proc/self/stat', { encoding: 'utf8' }))
  if (text instanceof Error || text === null || text === undefined) return options.fallback_pid ?? 0
  return Number.parseInt(String(text).split(' ')[0], 10) || (options.fallback_pid ?? 0)
}
const make_activation = (source, count_text, names_text) => {
  const parsed = Number.parseInt(String(count_text ?? '0'), 10),
    count = Number.isFinite(parsed) && parsed > 0 ? parsed : 0
  const names = (typeof names_text === 'string' && names_text !== '' ? names_text.split(':') : []).slice(0, count)
  const fds = Array.from({ length: count }, (_, index) => ({ name: names[index] ?? null, fd: 3 + index }))
  return { source, active: true, count, names, fds }
}
export const parse_activation_env = (env_map = {}, options = {}) => {
  const pid = options.pid
  if (has(env_map.LISTEN_PID)) {
    const matches = pid === undefined || pid === null || String(env_map.LISTEN_PID) === String(pid)
    if (matches) return make_activation('systemd', env_map.LISTEN_FDS, env_map.LISTEN_FDNAMES)
  }
  if (env_map.DOMINUX_ACTIVATION === '1') {
    return make_activation('dominux', env_map.DOMINUX_LISTEN_FDS, env_map.DOMINUX_LISTEN_NAMES)
  }
  return { source: 'none', active: false, count: 0, names: [], fds: [] }
}
export const listen_fds = async (env_map = {}, options = {}) => {
  const pid = options.pid !== undefined ? options.pid : await self_pid(options)
  return parse_activation_env(env_map, { ...options, pid })
}
export const listener_map = (activation) =>
  new Map(
    (activation?.fds ?? []).filter((entry) => typeof entry.name === 'string').map((entry) => [entry.name, entry.fd]),
  )
const missing_socket = (name) => {
  const error = new Error(`missing activated socket ${name}`)
  error.exitCode = 2
  return error
}
export const require_listener = (activation, name) => {
  if (!activation || activation.source === 'none') return null
  const fd = listener_map(activation).get(name)
  return fd === undefined ? missing_socket(name) : fd
}
export const create_worker_activation = async (env_map = {}, options = {}) => {
  const activation = await listen_fds(env_map, options), by_name = listener_map(activation)
  return {
    ...activation,
    listen: (name) => {
      if (activation.source === 'none') return null
      const fd = by_name.get(name)
      if (fd === undefined) throw missing_socket(name)
      return fd
    },
  }
}
export const is_socket_stat = (info) => Boolean(info) && (Number(info.mode ?? 0) & SOCKET_TYPE_MASK) === SOCKET_TYPE
const socket_directory = (path) => path.replace(/\/[^/]*$/, '') || '/',
  is_shared_socket = (path, mode) => mode === 0o666 || path.startsWith('/run/dbus/')
export const ensure_socket_directory = async (path, options = {}) => {
  const dir = socket_directory(path),
    created = await Promise.resolve().then(() => (options.mkdir ?? mkdir)(dir)).then(as_true, the_error)
  if (created instanceof Error && is_permission(created)) return created
  const mode = options.shared === true ? SHARED_DIR_MODE : PRIVATE_DIR_MODE
  await Promise.resolve().then(() => (options.chmod ?? chmod)(dir, mode)).catch(the_error)
  return null
}
const close_probe = async (made, options = {}) => {
  if (typeof made?.close === 'function') {
    await attempt(() => made.close())
    return
  }
  if (Number.isInteger(made) && made >= 0) await attempt(() => (options.close ?? unix.closeFd)(made))
}
const probe_unix_connect = async (path, options = {}) => {
  const connect = options.connect_unix ?? ((target) => unix.connect({ path: target }))
  const made = await attempt(() => connect(path))
  if (!(made instanceof Error) && made !== null && made !== undefined) {
    await close_probe(made, options)
    return { state: 'live' }
  }
  if (!(made instanceof Error)) return { state: 'absent' }
  if (is_connection_refused(made)) return { state: 'refused' }
  if (is_absent(made)) return { state: 'absent' }
  if (is_permission(made)) return { state: 'permission', error: made }
  return { state: 'error', error: made }
}
export const inspect_socket_path = async (path, options = {}) => {
  const info = await attempt(() => (options.stat ?? stat)(path))
  if (info === null || info === undefined || info instanceof Error) return { ok: true, state: 'absent' }
  if (!is_socket_stat(info)) {
    return { ok: false, code: 'socket-path-occupied', message: `${path} exists and is not a socket` }
  }
  const probed = await attempt(() => (options.probe_connect ?? probe_unix_connect)(path, options))
  if (probed instanceof Error) return { ok: false, code: 'socket-error', message: probed.message }
  if (probed.state === 'live') return { ok: true, state: 'live', path }
  if (probed.state === 'refused' || probed.state === 'absent') return { ok: true, state: 'refused' }
  if (probed.state === 'permission') {
    return {
      ok: false,
      code: 'socket-permission',
      message: `${path}: permission denied (system bus/bluetooth needs root)`,
    }
  }
  return { ok: false, code: 'socket-error', message: probed.error?.message ?? `${path}: connect failed` }
}
const bind_code = (error) => {
  if (is_permission(error)) return 'socket-permission'
  if (errno_of(error) === ERRNO.EADDRINUSE || error?.code === 'EADDRINUSE') return 'socket-path-occupied'
  return 'socket-error'
}
export const create_listener_at = async (spec, options = {}) => {
  const path = spec.path,
    mode = spec.mode ?? 0o600,
    shared = spec.shared ?? is_shared_socket(path, mode)
  const dir_error = await ensure_socket_directory(path, { ...options, shared })
  if (dir_error instanceof Error) {
    return { ok: false, code: is_permission(dir_error) ? 'socket-permission' : 'socket-error', message: dir_error.message }
  }
  const inspected = await inspect_socket_path(path, options)
  if (inspected.ok !== true) return inspected
  if (inspected.state === 'live') return { ok: true, state: 'external', path, name: spec.name ?? null, socket: spec }
  if (inspected.state === 'refused') await attempt(() => (options.remove ?? remove)(path)).catch(the_error)
  const handle = await attempt(() =>
    unix.listen({ path }, { mode, backlog: options.backlog ?? DEFAULT_BACKLOG })
  )
  if (handle instanceof Error) {
    return { ok: false, code: bind_code(handle), message: handle.message ?? `bind ${path} failed` }
  }
  const listener = { name: spec.name ?? null, path, mode, activation: spec.activation ?? 'eager', owned: true, fd: handle.fd, handle }
  return { ok: true, state: 'owned', path, listener }
}
export const create_listener = async (socket, roots, options = {}) =>
  create_listener_at({ ...socket, path: socket_path(socket, roots) }, options)
export const activation_environment = (listeners = []) => {
  const live = listeners.filter((listener) => typeof listener?.fd === 'number' && listener.fd >= 0)
  if (live.length === 0) return {}
  return {
    DOMINUX_ACTIVATION: '1',
    DOMINUX_LISTEN_FDS: String(live.length),
    DOMINUX_LISTEN_NAMES: live.map((listener) => listener.name ?? '').join(':'),
  }
}
export const listener_fds = (listeners = []) =>
  listeners.filter((listener) => typeof listener?.fd === 'number' && listener.fd >= 0).map((listener) => listener.fd)
const close_listener = async (listener) => {
  if (listener === null || listener === undefined) return null
  if (listener.handle !== undefined && typeof listener.handle?.close === 'function') {
    await attempt(() => listener.handle.close())
    return null
  }
  if (typeof listener.fd === 'number' && listener.fd >= 0) await attempt(() => unix.closeFd(listener.fd))
  return null
}
export const close_listeners = async (listeners = [], options = {}) => {
  for (const listener of listeners) {
    if (listener?.owned === true) await close_listener(listener)
  }
  return null
}
export const unlink_listeners = async (listeners = [], options = {}) => {
  const remove_fn = options.remove ?? remove
  for (const listener of listeners) {
    if (listener?.owned === true && typeof listener.path === 'string') {
      await Promise.resolve().then(() => remove_fn(listener.path)).catch(the_error)
    }
  }
  return null
}
export const release_listeners = async (listeners = [], options = {}) => {
  await close_listeners(listeners, options)
  await unlink_listeners(listeners, options)
  return null
}
const ready_contains = (ready, fd) => {
  if (ready === null || ready === undefined) return false
  if (ready instanceof Map) return ready.has(fd)
  if (typeof ready.has === 'function') return ready.has(fd)
  return false
}
const listener_readable = async (listener, options = {}) => {
  if (listener === null || listener === undefined || typeof listener.fd !== 'number') return false
  if (ready_contains(options.ready, listener.fd)) return true
  return (await poll_listeners([listener], options)) === listener
}
export const poll_listeners = async (listeners = [], options = {}) => {
  const list = (Array.isArray(listeners) ? listeners : []).filter((listener) => typeof listener?.fd === 'number')
  if (list.length === 0) return null
  if (options.ready !== undefined && options.ready !== null) {
    return list.find((listener) => ready_contains(options.ready, listener.fd)) ?? null
  }
  const ms = Number.isFinite(options.timeout_ms) ? Math.max(0, Math.ceil(options.timeout_ms)) : 0
  const ready = await attempt(() =>
    waitAny(list.map((listener) => ({ fd: listener.fd, events: READ_EVENTS })), {
      timeout: ms,
      ...(options.signal ? { signal: options.signal } : {}),
    })
  )
  if (ready instanceof Error || !Array.isArray(ready) || ready.length === 0) return null
  const seen = new Set(ready.map((entry) => entry.fd))
  return list.find((listener) => seen.has(listener.fd)) ?? null
}
export const standalone_listener = async (socket, roots, options = {}) => {
  const result = await create_listener(socket, roots, options)
  if (result.ok !== true) return new Error(result.message ?? 'cannot bind socket')
  if (result.state !== 'owned') return new Error(`socket ${result.path} is owned by another process`)
  return result.listener
}
