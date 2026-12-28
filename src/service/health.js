import { stat } from 'rt:io'
const the_error = (error) => error, attempt = (fn) => Promise.resolve().then(fn).catch(the_error)
export const HEALTH_KINDS = Object.freeze(['socket', 'dbus-name', 'path', 'watchdog'])
const runtime_of = (options) => options.roots?.runtime ?? options.runtime ?? ''
export const health_path = (path, runtime) => {
  const text = String(path)
  return text.startsWith('/') || runtime === '' ? text : `${runtime}/${text}`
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
const default_exists = async (path) => !((await attempt(() => stat(path))) instanceof Error), on_demand_socket = (definition, resolved_path, runtime) =>
  (definition?.sockets ?? []).some((socket) => socket?.activation === 'on-demand' && health_path(socket.path, runtime) === resolved_path)
const checked = async (check, ...args) => health_boolean(await attempt(() => check(...args)))
const probe_socket = async (health, options) => {
  if (typeof health.path !== 'string' || health.path === '') return null
  const runtime = runtime_of(options), path = health_path(health.path, runtime), checks = options.checks ?? {}
  if (options.connect === true && !on_demand_socket(options.definition, path, runtime)) {
    const connect = check_of(checks, 'connect_socket') ?? check_of(checks, 'connect')
    if (connect !== null) return checked(connect, path)
  }
  const socket = check_of(checks, 'socket')
  if (socket !== null) return checked(socket, path)
  const exists = check_of(checks, 'exists')
  return exists !== null ? checked(exists, path) : default_exists(path)
}
const probe_path = async (health, options) => {
  if (typeof health.path !== 'string' || health.path === '') return null
  const path = health_path(health.path, runtime_of(options)), check = check_of(options.checks ?? {}, 'path') ?? check_of(options.checks ?? {}, 'exists')
  return check !== null ? checked(check, path) : default_exists(path)
}
const probe_dbus_name = async (health, options) => {
  if (typeof health.name !== 'string' || health.name === '') return null
  const check = check_of(options.checks ?? {}, 'dbus_name')
  return check === null ? null : checked(check, health.name, health.bus ?? 'session')
}
const probe_watchdog = async (options) => {
  const check = check_of(options.checks ?? {}, 'watchdog')
  if (check !== null) return checked(check, options.record ?? null, options.definition ?? null)
  if ((options.record ?? null) === null) return null
  return options.record.active === 'active' && options.record.lastError !== 'watchdog-timeout'
}
export const probe_health = async (health, options = {}) => {
  if (health === null || health === undefined || typeof health.kind !== 'string' || !HEALTH_KINDS.includes(health.kind)) return null
  if (health.kind === 'socket') return probe_socket(health, options)
  if (health.kind === 'path') return probe_path(health, options)
  if (health.kind === 'dbus-name') return probe_dbus_name(health, options)
  return probe_watchdog(options)
}
export const probe_definition_health = (definition, options = {}) =>
  probe_health(definition?.health ?? null, { ...options, definition })
