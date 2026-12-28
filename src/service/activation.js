// activation — unix stream listener creation, stale-socket ownership and the
// fd 3.. activation contract shared by the supervisor and built-in workers.

import { stat, mkdir, chmod, remove, readFile } from 'rt:io'
import { socket_path } from './settings.js'
import * as sock from '../backend/sock.js'

export const SOCKET_TYPE_MASK = 0o170000
export const SOCKET_TYPE = 0o140000
export const DEFAULT_BACKLOG = 64
export const SHARED_DIR_MODE = 0o755
export const PRIVATE_DIR_MODE = 0o700

const the_error = (error) => error
const the_null = () => null
const as_true = () => true
const as_false = () => false

const has = (value) => value !== undefined && value !== null && value !== ''

export const self_pid = async (options = {}) => {
  const text = await readFile('/proc/self/stat', { encoding: 'utf8' }).catch(the_null)
  if (text === null) return options.fallback_pid ?? 0
  return Number.parseInt(String(text).split(' ')[0], 10) || (options.fallback_pid ?? 0)
}

const split_names = (text) => (typeof text === 'string' && text !== '' ? text.split(':') : [])

const make_activation = (source, count_text, names_text) => {
  const parsed = Number.parseInt(String(count_text ?? '0'), 10)
  const count = Number.isFinite(parsed) && parsed > 0 ? parsed : 0
  const names = split_names(names_text).slice(0, count)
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

export const activation_fds = listen_fds
export const parse_listen_env = parse_activation_env

export const listener_map = (activation) =>
  new Map((activation?.fds ?? []).filter((entry) => typeof entry.name === 'string').map((entry) => [entry.name, entry.fd]))

export const require_listener = (activation, name) => {
  if (!activation || activation.source === 'none') return null
  const fd = listener_map(activation).get(name)
  if (fd === undefined) {
    const error = new Error(`missing activated socket ${name}`)
    error.exitCode = 2
    return error
  }
  return fd
}

export const resolve_listener = (activation, name) => require_listener(activation, name)

export const create_worker_activation = async (env_map = {}, options = {}) => {
  const activation = await listen_fds(env_map, options)
  const by_name = listener_map(activation)
  return {
    ...activation,
    listen: (name) => {
      if (activation.source === 'none') return null
      const fd = by_name.get(name)
      if (fd === undefined) {
        const error = new Error(`missing activated socket ${name}`)
        error.exitCode = 2
        throw error
      }
      return fd
    },
  }
}

export const is_socket_stat = (info) => Boolean(info) && (Number(info.mode ?? 0) & SOCKET_TYPE_MASK) === SOCKET_TYPE
export const is_socket = is_socket_stat

const socket_directory = (path) => path.replace(/\/[^/]*$/, '') || '/'
const is_shared_socket = (path, mode) => mode === 0o666 || path.startsWith('/run/dbus/')

export const ensure_socket_directory = async (path, options = {}) => {
  const dir = socket_directory(path)
  const mkdir_fn = options.mkdir ?? mkdir
  const chmod_fn = options.chmod ?? chmod
  const created = await Promise.resolve().then(() => mkdir_fn(dir)).then(as_true, the_error)
  if (created instanceof Error) {
    if (created.errno === sock.ERRNO.EACCES || created.errno === sock.ERRNO.EPERM) return created
  }
  const mode = options.shared === true ? SHARED_DIR_MODE : PRIVATE_DIR_MODE
  await Promise.resolve().then(() => chmod_fn(dir, mode)).catch(the_error)
  return null
}

export const probe_unix_connect = async (path, options = {}) => {
  const connect = options.connect_unix ?? sock.connect_unix
  const close = options.close ?? sock.close
  const fd = await Promise.resolve().then(() => connect(path, options.sock_options ?? {})).catch(the_error)
  if (!(fd instanceof Error) && typeof fd === 'number' && fd >= 0) {
    await close(fd, options.sock_options ?? {})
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
  const stat_fn = options.stat ?? stat
  const info = await Promise.resolve().then(() => stat_fn(path)).catch(the_null)
  if (info === null || info === undefined) return { ok: true, state: 'absent' }
  if (!is_socket_stat(info)) {
    return { ok: false, code: 'socket-path-occupied', message: `${path} exists and is not a socket` }
  }
  const connect = options.probe_connect ?? probe_unix_connect
  const probed = await Promise.resolve().then(() => connect(path, options)).catch(the_error)
  if (probed instanceof Error) return { ok: false, code: 'socket-error', message: probed.message }
  if (probed.state === 'live') return { ok: true, state: 'live', path }
  if (probed.state === 'refused' || probed.state === 'absent') return { ok: true, state: 'refused' }
  if (probed.state === 'permission') {
    return { ok: false, code: 'socket-permission', message: `${path}: permission denied (system bus/bluetooth needs root)` }
  }
  return { ok: false, code: 'socket-error', message: probed.error?.message ?? `${path}: connect failed` }
}

const bind_code = (error) => {
  if (error?.errno === sock.ERRNO.EACCES || error?.errno === sock.ERRNO.EPERM) return 'socket-permission'
  if (error?.errno === sock.ERRNO.EADDRINUSE) return 'socket-path-occupied'
  return 'socket-error'
}

export const create_listener_at = async (spec, options = {}) => {
  const path = spec.path
  const mode = spec.mode ?? 0o600
  const shared = spec.shared ?? is_shared_socket(path, mode)
  const dir_error = await ensure_socket_directory(path, { ...options, shared })
  if (dir_error instanceof Error) {
    return { ok: false, code: dir_error.errno === sock.ERRNO.EACCES || dir_error.errno === sock.ERRNO.EPERM ? 'socket-permission' : 'socket-error', message: dir_error.message }
  }
  const inspected = await inspect_socket_path(path, options)
  if (inspected.ok !== true) return inspected
  if (inspected.state === 'live') {
    return { ok: true, state: 'external', path, name: spec.name ?? null, socket: spec }
  }
  if (inspected.state === 'refused') await Promise.resolve().then(() => (options.remove ?? remove)(path)).catch(the_error)
  const create_fd = options.socket_unix ?? sock.socket_unix
  const fd = await Promise.resolve().then(() => create_fd(options.sock_options ?? {})).catch(the_error)
  if (fd instanceof Error) return { ok: false, code: bind_code(fd), message: fd.message }
  const bind_fn = options.bind_unix ?? sock.bind_unix
  const bound = await Promise.resolve().then(() => bind_fn(fd, path, mode, options.sock_options ?? {})).catch(the_error)
  if (bound instanceof Error) {
    await sock.close(fd, options.sock_options ?? {})
    return { ok: false, code: bind_code(bound), message: bound?.message ?? `bind ${path} failed` }
  }
  const listen_fn = options.listen_unix ?? sock.listen_unix
  const listening = await Promise.resolve().then(() => listen_fn(fd, options.backlog ?? DEFAULT_BACKLOG, options.sock_options ?? {})).catch(the_error)
  if (listening instanceof Error) {
    await sock.close(fd, options.sock_options ?? {})
    return { ok: false, code: bind_code(listening), message: listening.message }
  }
  const listener = {
    name: spec.name ?? null,
    path,
    mode,
    activation: spec.activation ?? 'eager',
    owned: true,
    fd,
  }
  return { ok: true, state: 'owned', path, listener }
}

export const create_listener = async (socket, roots, options = {}) => {
  const path = socket_path(socket, roots)
  return create_listener_at({ ...socket, path }, options)
}

export const bind_listener = create_listener
export const create_unix_listener = create_listener

export const activation_environment = (listeners = []) => {
  const live = listeners.filter((listener) => typeof listener?.fd === 'number' && listener.fd >= 0)
  if (live.length === 0) return {}
  return {
    DOMINUX_ACTIVATION: '1',
    DOMINUX_LISTEN_FDS: String(live.length),
    DOMINUX_LISTEN_NAMES: live.map((listener) => listener.name ?? '').join(':'),
  }
}

export const listener_environment = activation_environment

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

export const listener_readable = async (listener, options = {}) => {
  if (listener === null || listener === undefined || typeof listener.fd !== 'number') return false
  const ready = await sock.poll_ready(listener.fd, sock.POLLIN, 0, options.sock_options ?? {})
  return ready === true
}

export const poll_listeners = async (listeners = [], options = {}) => {
  for (const listener of listeners) {
    if (await listener_readable(listener, options)) return listener
  }
  return null
}

export const standalone_listener = async (socket, roots, options = {}) => {
  const result = await create_listener(socket, roots, options)
  if (result.ok !== true) return new Error(result.message ?? 'cannot bind socket')
  if (result.state !== 'owned') return new Error(`socket ${result.path} is owned by another process`)
  return result.listener
}
