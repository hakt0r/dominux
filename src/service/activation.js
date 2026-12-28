import { chmod, mkdir, readFile, remove, stat } from 'rt:io'
import { socket_path } from './settings.js'
import * as sock from '../backend/sock.js'
import { as_true, attempt, the_error, the_null } from '../async.js'
export const SOCKET_TYPE_MASK = 0o170000, SOCKET_TYPE = 0o140000, DEFAULT_BACKLOG = 64
const SHARED_DIR_MODE = 0o755,
  PRIVATE_DIR_MODE = 0o700
const has = (value) => value !== undefined && value !== null && value !== ''
const self_pid = async (options = {}) => {
  const text = await readFile('/proc/self/stat', { encoding: 'utf8' }).catch(the_null)
  if (text === null) return options.fallback_pid ?? 0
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
  if (created instanceof Error && (created.errno === sock.ERRNO.EACCES || created.errno === sock.ERRNO.EPERM)) {
    return created
  }
  const mode = options.shared === true ? SHARED_DIR_MODE : PRIVATE_DIR_MODE
  await Promise.resolve().then(() => (options.chmod ?? chmod)(dir, mode)).catch(the_error)
  return null
}
const probe_unix_connect = async (path, options = {}) => {
  const sock_options = options.sock_options ?? {},
    fd = await attempt(() => (options.connect_unix ?? sock.connect_unix)(path, sock_options))
  if (!(fd instanceof Error) && typeof fd === 'number' && fd >= 0) {
    await (options.close ?? sock.close)(fd, sock_options)
    return { state: 'live' }
  }
  if (!(fd instanceof Error)) return { state: 'absent' }
  if (fd.errno === sock.ERRNO.ECONNREFUSED || fd.code === 'ECONNREFUSED') return { state: 'refused' }
  if (fd.errno === sock.ERRNO.ENOENT || fd.code === 'ENOENT') return { state: 'absent' }
  if (fd.errno === sock.ERRNO.EACCES || fd.errno === sock.ERRNO.EPERM || fd.code === 'EACCES' || fd.code === 'EPERM') {
    return { state: 'permission', error: fd }
  }
  return { state: 'error', error: fd }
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
  if (error?.errno === sock.ERRNO.EACCES || error?.errno === sock.ERRNO.EPERM) return 'socket-permission'
  if (error?.errno === sock.ERRNO.EADDRINUSE) return 'socket-path-occupied'
  return 'socket-error'
}
export const create_listener_at = async (spec, options = {}) => {
  const path = spec.path,
    mode = spec.mode ?? 0o600,
    shared = spec.shared ?? is_shared_socket(path, mode),
    sock_options = options.sock_options ?? {}
  const dir_error = await ensure_socket_directory(path, { ...options, shared })
  if (dir_error instanceof Error) {
    const code = dir_error.errno === sock.ERRNO.EACCES || dir_error.errno === sock.ERRNO.EPERM
      ? 'socket-permission'
      : 'socket-error'
    return { ok: false, code, message: dir_error.message }
  }
  const inspected = await inspect_socket_path(path, options)
  if (inspected.ok !== true) return inspected
  if (inspected.state === 'live') return { ok: true, state: 'external', path, name: spec.name ?? null, socket: spec }
  if (inspected.state === 'refused') await attempt(() => (options.remove ?? remove)(path)).catch(the_error)
  const fd = await attempt(() => (options.socket_unix ?? sock.socket_unix)(sock_options))
  if (fd instanceof Error) return { ok: false, code: bind_code(fd), message: fd.message }
  const bound = await attempt(() => (options.bind_unix ?? sock.bind_unix)(fd, path, mode, sock_options))
  if (bound instanceof Error) {
    await sock.close(fd, sock_options)
    return { ok: false, code: bind_code(bound), message: bound?.message ?? `bind ${path} failed` }
  }
  const listening = await attempt(() =>
    (options.listen_unix ?? sock.listen_unix)(fd, options.backlog ?? DEFAULT_BACKLOG, sock_options)
  )
  if (listening instanceof Error) {
    await sock.close(fd, sock_options)
    return { ok: false, code: bind_code(listening), message: listening.message }
  }
  const listener = { name: spec.name ?? null, path, mode, activation: spec.activation ?? 'eager', owned: true, fd }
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
export const close_listeners = async (listeners = [], options = {}) => {
  for (const listener of listeners) {
    if (listener?.owned === true && typeof listener.fd === 'number' && listener.fd >= 0) {
      await sock.close(listener.fd, options.sock_options ?? {})
    }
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
const listener_readable = async (listener, options = {}) => {
  if (listener === null || listener === undefined || typeof listener.fd !== 'number') return false
  return (await sock.poll_ready(listener.fd, sock.POLLIN, 0, options.sock_options ?? {})) === true
}
export const poll_listeners = async (listeners = [], options = {}) => {
  for (const listener of listeners) if (await listener_readable(listener, options)) return listener
  return null
}
export const standalone_listener = async (socket, roots, options = {}) => {
  const result = await create_listener(socket, roots, options)
  if (result.ok !== true) return new Error(result.message ?? 'cannot bind socket')
  if (result.state !== 'owned') return new Error(`socket ${result.path} is owned by another process`)
  return result.listener
}
