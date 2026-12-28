// health — active probes for the health record of a service definition.
// Every probe is injectable so tests and doctor never touch the host directly.

import { stat } from 'rt:io'

const the_error = (error) => error

export const HEALTH_KINDS = Object.freeze(['socket', 'dbus-name', 'path', 'watchdog'])

const runtime_of = (options) => options.roots?.runtime ?? options.runtime ?? ''

export const health_path = (path, runtime) => {
  const text = String(path)
  if (text.startsWith('/') || runtime === '') return text
  return `${runtime}/${text}`
}

export const health_boolean = (value) => {
  if (value === null || value === undefined) return null
  if (value instanceof Error) return false
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') {
    if (['live', 'active', 'ok', 'healthy', 'owned', 'running'].includes(value)) return true
    if (['absent', 'inactive', 'missing', 'conflict', 'error', 'permission', 'dead'].includes(value)) return false
    return value !== ''
  }
  if (typeof value === 'object') {
    if (typeof value.healthy === 'boolean') return value.healthy
    if (typeof value.owned === 'boolean') return value.owned
    if (typeof value.ok === 'boolean') return value.ok
  }
  return Boolean(value)
}

const check_of = (checks, key) => (typeof checks?.[key] === 'function' ? checks[key] : null)

const default_exists = async (path) =>
  !((await Promise.resolve().then(() => stat(path)).catch(the_error)) instanceof Error)

const on_demand_socket = (definition, resolved_path, runtime) =>
  (definition?.sockets ?? []).some((socket) =>
    socket?.activation === 'on-demand' && health_path(socket.path, runtime) === resolved_path)

const probe_socket = async (health, options) => {
  if (typeof health.path !== 'string' || health.path === '') return null
  const runtime = runtime_of(options)
  const path = health_path(health.path, runtime)
  const checks = options.checks ?? {}
  const may_connect = options.connect === true && !on_demand_socket(options.definition, path, runtime)
  if (may_connect) {
    const connect = check_of(checks, 'connect_socket') ?? check_of(checks, 'connect')
    if (connect !== null) {
      return health_boolean(await Promise.resolve().then(() => connect(path)).catch(the_error))
    }
  }
  const socket = check_of(checks, 'socket')
  if (socket !== null) return health_boolean(await Promise.resolve().then(() => socket(path)).catch(the_error))
  const exists = check_of(checks, 'exists')
  if (exists !== null) return health_boolean(await Promise.resolve().then(() => exists(path)).catch(the_error))
  return default_exists(path)
}

const probe_path = async (health, options) => {
  if (typeof health.path !== 'string' || health.path === '') return null
  const path = health_path(health.path, runtime_of(options))
  const checks = options.checks ?? {}
  const check = check_of(checks, 'path') ?? check_of(checks, 'exists')
  if (check !== null) return health_boolean(await Promise.resolve().then(() => check(path)).catch(the_error))
  return default_exists(path)
}

const probe_dbus_name = async (health, options) => {
  if (typeof health.name !== 'string' || health.name === '') return null
  const check = check_of(options.checks ?? {}, 'dbus_name')
  if (check === null) return null
  const bus = health.bus ?? 'session'
  return health_boolean(await Promise.resolve().then(() => check(health.name, bus)).catch(the_error))
}

const probe_watchdog = async (options) => {
  const check = check_of(options.checks ?? {}, 'watchdog')
  if (check !== null) {
    return health_boolean(await Promise.resolve().then(() => check(options.record ?? null, options.definition ?? null)).catch(the_error))
  }
  const record = options.record ?? null
  if (record === null) return null
  return record.active === 'active' && record.lastError !== 'watchdog-timeout'
}

export const probe_health = async (health, options = {}) => {
  if (health === null || health === undefined) return null
  if (typeof health.kind !== 'string' || !HEALTH_KINDS.includes(health.kind)) return null
  if (health.kind === 'socket') return probe_socket(health, options)
  if (health.kind === 'path') return probe_path(health, options)
  if (health.kind === 'dbus-name') return probe_dbus_name(health, options)
  if (health.kind === 'watchdog') return probe_watchdog(options)
  return null
}

export const probe_definition_health = (definition, options = {}) =>
  probe_health(definition?.health ?? null, { ...options, definition })
