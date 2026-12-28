import { env as process_env, readFile, stat } from 'rt:io'
import { open_bus_transport } from '../backend/dbusd.js'
import { getuid } from '../backend/sock.js'
import { create_service_registry } from './services.js'
import { DEFAULT_POLICY_DIR, create_policy } from './policy.js'
import { create_server } from './server.js'
import { probe_driver } from './probe.js'
import { run_loop } from './loop.js'
import { DEFAULT_ACTIVATION_TIMEOUT_MS, DEFAULT_MAX_PENDING_CALLS, DEFAULT_MAX_QUEUE_FDS, MAX_UNIX_FDS } from './limits.js'
import { noop, safe_call, the_null } from './util.js'

const LIMIT_SPECS = Object.freeze([
  ['max_message_length', 'DOMINUX_DBUS_MAX_MESSAGE_LENGTH', undefined, 1],
  ['max_queue_bytes', 'DOMINUX_DBUS_MAX_QUEUE_BYTES', undefined, 1],
  ['max_queue_fds', 'DOMINUX_DBUS_MAX_QUEUE_FDS', undefined, 1],
  ['max_connections', 'DOMINUX_DBUS_MAX_CONNECTIONS', undefined, 1],
  ['max_match_rules', 'DOMINUX_DBUS_MAX_MATCH_RULES', undefined, 1],
  ['max_unix_fds', 'DOMINUX_DBUS_MAX_UNIX_FDS', undefined, 0],
  ['max_pending_calls', 'DOMINUX_DBUS_MAX_PENDING_CALLS', undefined, 1],
  ['auth_timeout_ms', 'DOMINUX_DBUS_AUTH_TIMEOUT_MS', undefined, 0],
  ['activation_timeout_ms', 'DOMINUX_DBUS_ACTIVATION_TIMEOUT_MS', undefined, 1],
])

const LIMIT_KEYS = LIMIT_SPECS.map(([, key]) => key)
const CONFIG_KEYS = Object.freeze([
  'DOMINUX_SERVICE',
  'DOMINUX_SCOPE',
  'DOMINUX_RUNTIME_DIR',
  'DOMINUX_SERVICE_STATE_DIR',
  'DOMINUX_DBUS_SOCKET',
  'DOMINUX_DBUS_POLL_MS',
  'DOMINUX_DBUS_ALLOW_ANONYMOUS',
  'DOMINUX_DBUS_ALLOW_UNIX_FD',
  'DOMINUX_DBUS_POLICY_DIR',
  'DOMINUX_DBUS_SERVICE_DIRS',
  'DOMINUX_DBUS_CONTROL_SOCKET',
  'DOMINUX_DBUS_ACTIVATION_BACKEND',
  'DOMINUX_DBUS_ALLOW_SYSTEM_EXEC',
  'DOMINUX_MACHINE_ID',
  'DOMINUX_ACTIVATION',
  'DOMINUX_LISTEN_FDS',
  'DOMINUX_LISTEN_NAMES',
  'LISTEN_FDS',
  'LISTEN_FDNAMES',
  'LISTEN_PID',
  ...LIMIT_KEYS,
])

const merged_env = (ctx) => {
  const out = {}
  for (const key of CONFIG_KEYS) {
    const value = process_env(key)
    if (value !== null && value !== undefined) out[key] = value
  }
  const supplied = ctx?.env
  if (supplied !== null && typeof supplied === 'object') {
    for (const [key, value] of Object.entries(supplied)) if (value !== undefined) out[key] = value
  }
  return out
}

const config_error = (message, exitCode = 2) => {
  const error = new Error(message)
  error.exitCode = exitCode
  return error
}

const parse_bool = (value, fallback) => {
  if (value === undefined || value === null || value === '') return fallback
  if (value === true || value === '1' || value === 'true') return true
  if (value === false || value === '0' || value === 'false') return false
  return fallback
}

const parse_limits = (env) => {
  const limits = {}
  for (const [field, key, fallback, min] of LIMIT_SPECS) {
    const raw = env[key]
    if (raw === undefined || raw === null || raw === '') {
      if (fallback !== undefined) limits[field] = fallback
      continue
    }
    const parsed = Number(raw)
    if (!Number.isFinite(parsed) || parsed < min) return config_error(`invalid ${key}: ${JSON.stringify(raw)}`)
    limits[field] = Math.floor(parsed)
  }
  return limits
}

const scope_of = (env) => {
  const raw = env.DOMINUX_SCOPE
  const scope = raw === undefined || raw === null || raw === '' ? (env.DOMINUX_SERVICE === 'dbus-system' ? 'system' : 'session') : String(raw)
  if (scope !== 'session' && scope !== 'system') return config_error(`invalid DOMINUX_SCOPE: ${JSON.stringify(scope)}`)
  return scope
}

const socket_path_of = (scope, runtime, env) => {
  if (typeof env.DOMINUX_DBUS_SOCKET === 'string' && env.DOMINUX_DBUS_SOCKET !== '') return env.DOMINUX_DBUS_SOCKET
  return scope === 'session' ? `${runtime}/bus` : '/run/dbus/system_bus_socket'
}

const is_activation = (env) => env.DOMINUX_ACTIVATION === '1' || Number(env.LISTEN_FDS ?? '0') > 0

const service_dirs_of = (env, ctx) => {
  if (Array.isArray(ctx?.service_dirs)) return ctx.service_dirs
  const raw = env.DOMINUX_DBUS_SERVICE_DIRS
  if (typeof raw !== 'string' || raw === '') return undefined
  return raw.split(':').filter((entry) => entry !== '')
}

const read_config = (ctx) => {
  const env = merged_env(ctx)
  const scope = scope_of(env)
  if (scope instanceof Error) return scope
  const runtime = typeof ctx?.runtime === 'string' && ctx.runtime !== '' ? ctx.runtime : (env.DOMINUX_RUNTIME_DIR ?? '')
  if (runtime === '') return config_error('DOMINUX_RUNTIME_DIR is not set')
  const limits = parse_limits(env)
  if (limits instanceof Error) return limits
  const interval = Number(env.DOMINUX_DBUS_POLL_MS)
  const interval_ms = Number.isFinite(interval) && interval >= 0 ? Math.floor(interval) : 5
  const max_unix_fds = limits.max_unix_fds ?? MAX_UNIX_FDS
  const requested_fd = parse_bool(env.DOMINUX_DBUS_ALLOW_UNIX_FD, true)
  const policy_dir = ctx?.policy_dir ?? env.DOMINUX_DBUS_POLICY_DIR ?? DEFAULT_POLICY_DIR
  const control_socket = ctx?.control_socket ?? env.DOMINUX_DBUS_CONTROL_SOCKET ?? `${runtime}/service.sock`
  const activation_backend = ctx?.activation_backend ?? env.DOMINUX_DBUS_ACTIVATION_BACKEND ?? 'auto'
  const allow_system_exec = parse_bool(
    ctx?.allow_system_exec ?? env.DOMINUX_DBUS_ALLOW_SYSTEM_EXEC,
    scope !== 'system',
  )
  return {
    scope,
    runtime,
    activation: is_activation(env),
    socket_path: socket_path_of(scope, runtime, env),
    socket_mode: scope === 'system' ? 0o666 : 0o600,
    allow_anonymous: parse_bool(env.DOMINUX_DBUS_ALLOW_ANONYMOUS, false),
    allow_unix_fd: requested_fd && max_unix_fds > 0,
    interval_ms,
    machine_id: typeof ctx?.machine_id === 'string' && ctx.machine_id !== '' ? ctx.machine_id : (env.DOMINUX_MACHINE_ID ?? undefined),
    policy_dir,
    policy_enforce_permissions: ctx?.policy_enforce_permissions ?? (scope === 'system'),
    service_dirs: service_dirs_of(env, ctx),
    control_socket,
    activation_backend,
    allow_system_exec,
    max_unix_fds,
    max_queue_fds: limits.max_queue_fds ?? DEFAULT_MAX_QUEUE_FDS,
    max_pending_calls: limits.max_pending_calls ?? DEFAULT_MAX_PENDING_CALLS,
    activation_timeout_ms: limits.activation_timeout_ms ?? DEFAULT_ACTIVATION_TIMEOUT_MS,
    ...limits,
  }
}

const socket_directory = (path) => path.replace(/\/[^/]*$/, '') || '/'

const directory_exists = async (path) => {
  const info = await Promise.resolve().then(() => stat(path)).catch(the_null)
  if (info === null || info === undefined) return false
  return typeof info.isDirectory === 'function' ? info.isDirectory() : true
}

const null_transport = () => ({
  poll: () => false,
  accept: () => null,
  close: () => undefined,
})

const activated_listener = async (ctx, scope) => {
  if (typeof ctx.listen !== 'function') return null
  const first = await safe_call(() => ctx.listen('bus'))
  if (!(first instanceof Error)) return first
  if (scope !== 'system') return first
  const second = await safe_call(() => ctx.listen('system'))
  return second instanceof Error ? first : second
}

const select_transport = async (ctx, config) => {
  if (ctx.transport) return { transport: ctx.transport, owned: false }
  const listener = await activated_listener(ctx, config.scope)
  if (listener instanceof Error) return listener
  if (typeof listener === 'number' && listener >= 0) {
    const opened = await open_bus_transport({ fd: listener, max_unix_fds: config.max_unix_fds })
    if (opened instanceof Error) return config_error(opened.message, 1)
    return { transport: opened, owned: true }
  }
  if (config.activation) return config_error('missing activated socket bus')
  if (!await directory_exists(socket_directory(config.socket_path))) {
    return { transport: null_transport(), owned: false }
  }
  const opened = await open_bus_transport({
    path: config.socket_path,
    mode: config.socket_mode,
    max_unix_fds: config.max_unix_fds,
  })
  if (opened instanceof Error) return config_error(opened.message, 1)
  return { transport: opened, owned: true }
}

const load_policy = async (ctx, config) => {
  const log = typeof ctx.log === 'function' ? ctx.log : noop
  if (ctx.policy) return ctx.policy
  const policy = create_policy({
    scope: config.scope,
    dir: config.policy_dir,
    enforce_permissions: config.policy_enforce_permissions,
    log,
  })
  const error = await policy.reload()
  if (error instanceof Error && config.scope === 'system') return config_error(`invalid system policy: ${error.message}`, 2)
  return policy
}

const load_registry = async (ctx, config) => {
  if (ctx.activator !== undefined) return null
  if (ctx.service_registry) return ctx.service_registry
  const log = typeof ctx.log === 'function' ? ctx.log : noop
  const registry = create_service_registry({
    scope: config.scope,
    env: merged_env(ctx),
    dirs: config.service_dirs,
    readDir: ctx.readDir,
    readFile: ctx.readFile,
    log,
  })
  await registry.reload()
  return registry
}

const self_uid_of = async (ctx) => {
  if (Number.isInteger(ctx.uid)) return ctx.uid
  const uid = await safe_call(() => getuid())
  return typeof uid === 'number' ? uid : null
}

const self_pid_of = async (ctx) => {
  if (Number.isInteger(ctx.pid)) return ctx.pid
  const text = await Promise.resolve().then(() => readFile('/proc/self/stat', { encoding: 'utf8' })).catch(the_null)
  if (text === null) return null
  const pid = Number.parseInt(String(text).split(' ')[0], 10)
  return Number.isInteger(pid) && pid > 0 ? pid : null
}

export const run_bus = async (ctx = {}) => {
  const config = read_config(ctx)
  if (config instanceof Error) throw config
  const selected = await select_transport(ctx, config)
  if (selected instanceof Error) throw selected
  const policy = await load_policy(ctx, config)
  if (policy instanceof Error) throw policy
  const registry = await load_registry(ctx, config)
  const activation_options = {
    ...(ctx.activation_options ?? {}),
    runtime: config.runtime,
    socket_path: config.socket_path,
    control_socket: config.control_socket,
    backend: ctx.activation_backend ?? config.activation_backend,
    allow_exec: config.allow_system_exec,
  }
  const server = create_server({
    transport: selected.transport,
    guid: ctx.guid,
    machine_id: config.machine_id,
    policy,
    service_registry: registry ?? undefined,
    activation: ctx.activator !== undefined ? undefined : activation_options,
    activator: ctx.activator,
    activation_timeout_ms: config.activation_timeout_ms,
    max_message_length: config.max_message_length,
    max_queue_bytes: config.max_queue_bytes,
    max_queue_fds: config.max_queue_fds,
    max_connections: config.max_connections,
    max_match_rules: config.max_match_rules,
    max_unix_fds: config.max_unix_fds,
    max_pending_calls: config.max_pending_calls,
    auth_timeout_ms: config.auth_timeout_ms,
    allow_anonymous: config.allow_anonymous,
    allow_unix_fd: config.allow_unix_fd,
    self_uid: await self_uid_of(ctx),
    self_pid: await self_pid_of(ctx),
    now: ctx.now,
    crypto: ctx.crypto,
    log: ctx.log,
  })
  if (server instanceof Error) {
    const error = config_error(server.message, 1)
    throw error
  }
  const probe = await probe_driver(server)
  if (probe instanceof Error) {
    await server.close()
    const error = config_error(`readiness probe failed: ${probe.message}`, 1)
    throw error
  }
  await ctx.ready?.()
  ctx.status?.(`${config.scope} bus ready`)
  await run_loop(server, { signal: ctx.signal, interval_ms: config.interval_ms, sleep: ctx.sleep })
}
