import { env } from 'rt:io'

const home_of = (options) => options.home ?? env('HOME') ?? '/'
const xdg_of = (options, key, fallback) => {
  if (options[key] !== undefined) return options[key]
  const value = env(key)
  return value === null || value === '' ? fallback : value
}

const state_base = (options) => {
  if (options.state !== undefined && options.state !== null) return options.state
  return `${xdg_of(options, 'xdg_state_home', `${home_of(options)}/.local/state`)}/dominux`
}

const user_runtime = (options) =>
  xdg_of(options, 'xdg_runtime_dir', `/run/user/${options.uid ?? env('UID') ?? '0'}`) + '/dominux'

export const scope_roots = (options = {}) => {
  const scope = options.scope ?? 'session'
  const base = state_base(options)
  if (scope === 'system') return { scope, runtime: '/run/dominux', state: '/var/lib/dominux', log: '/var/log/dominux' }
  if (scope === 'user') {
    const runtime = user_runtime(options)
    return { scope, runtime, state: base, log: `${base}/logs` }
  }
  const session_id = options.session_id ?? 'default'
  return {
    scope: 'session',
    session_id,
    runtime: `${base}/runtime/${session_id}`,
    state: `${base}/service/${session_id}`,
    log: `${base}/logs/${session_id}`,
  }
}

export const resolve_path = (path, root) => (String(path).startsWith('/') ? String(path) : `${root}/${path}`)

export const service_runtime_dir = (definition, roots) =>
  resolve_path(definition.runtimeDir ?? `services/${definition.name}`, roots.runtime)

export const service_state_dir = (definition, roots) =>
  resolve_path(definition.stateDir ?? definition.name, roots.state)

export const service_log_file = (definition, roots) => `${roots.log}/${definition.name}.log`

export const socket_path = (socket, roots) => resolve_path(socket.path, roots.runtime)

export const ready_path = (ready, roots) => {
  const path = ready.startsWith('path:') ? ready.slice('path:'.length) : ready
  return resolve_path(path, roots.runtime)
}

export const notify_socket_path = (definition, roots) => `${roots.runtime}/notify/${definition.name}.sock`

export const expand_env_value = (value, paths) =>
  String(value).split('{runtime}').join(paths.runtime).split('{state}').join(paths.state)

export const service_environment = (definition, roots, options = {}) => {
  const state = service_state_dir(definition, roots)
  const fixed = {
    DOMINUX_SERVICE: definition.name,
    DOMINUX_SCOPE: definition.scope,
    DOMINUX_RUNTIME_DIR: roots.runtime,
    DOMINUX_SERVICE_STATE_DIR: state,
  }
  if (definition.scope === 'session' && options.session_id !== undefined) fixed.DOMINUX_SESSION_ID = String(options.session_id)
  if (definition.ready === 'notify' || definition.watchdogSec > 0) {
    fixed.NOTIFY_SOCKET = notify_socket_path(definition, roots)
  }
  const expanded = Object.fromEntries(
    Object.entries(definition.env ?? {}).map(([key, value]) => [key, expand_env_value(value, { runtime: roots.runtime, state })]),
  )
  return { ...(options.base_env ?? {}), ...fixed, ...expanded }
}


