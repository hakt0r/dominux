import { normalize } from '../../src/service/definition.js'
import { SYSTEM_HINT } from '../../src/service/privileges.js'
const MANAGED_BY = Object.freeze(['auto', 'systemd', 'session'])
const ENABLED_STATES = new Set(['enabled', 'enabled-runtime', 'static', 'alias', 'indirect', 'generated'])
const has = (collection, value) => {
  if (collection === null || collection === undefined) return false
  if (typeof collection.has === 'function') return collection.has(value)
  if (Array.isArray(collection)) return collection.includes(value)
  if (typeof collection === 'object') return collection[value] === true
  return false
}
export const unit_name = (name) => `dominux-${name}.service`
export const managed_by_of = (context = {}) => {
  if (context.builtin === true) return 'session'
  const value = String(context.managed_by ?? context.env?.DOMINUX_MANAGED_BY ?? 'auto').toLowerCase()
  return MANAGED_BY.includes(value) ? value : 'auto'
}
const foreign = (context) =>
  context.live === true || context.foreign === true || context.live_socket === true ||
  context.live_name === true || context.host === 'foreign' || context.host === 'live'
const enabled_value = (value, unit) => {
  if (value === undefined || value === null) return null
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') return ENABLED_STATES.has(value)
  return has(value, unit)
}
const systemd_state = (definition, context) => {
  const unit = unit_name(definition.name), scope_key = definition.scope === 'system' ? 'system' : 'user', nested = context.systemd?.[scope_key]
  const source = nested !== null && typeof nested === 'object' ? nested : context.systemd ?? {}
  const reach_map = context.systemd_reachable_by_scope ?? source.reachable_by_scope ?? null
  const scoped_reach = reach_map !== null && typeof reach_map === 'object' && Object.hasOwn(reach_map, scope_key)
    ? reach_map[scope_key] === true
    : null
  const reachable = scoped_reach !== null ? scoped_reach : context.systemd_reachable ?? source.reachable ?? false
  const loaded_flag = context.unit_loaded ?? source.loaded ?? (source.units?.[unit]?.loaded), loaded = loaded_flag !== undefined && loaded_flag !== null
    ? loaded_flag === true
    : has(context.systemd_units, unit) || has(source.units, unit)
  const enabled_explicit = context.unit_enabled ?? source.enabled ?? source.units?.[unit]?.enabled ?? context.systemd_enabled
  const enabled = enabled_explicit === undefined || enabled_explicit === null ? loaded : enabled_value(enabled_explicit, unit) === true
  return { reachable, loaded, enabled }
}
const result = (manager, reason, extra = {}) => ({ manager, disabled: false, reason, hint: null, ...extra })
const session_result = (reason) => result('session', reason), systemd_result = (reason) => result('systemd', reason)
const host_result = (reason) => result('host', reason, { observe: true })
const disabled_result = (reason, hint = null) => ({ manager: null, disabled: true, reason, hint })
const system_fallback = (context) => {
  const uid = context.uid ?? context.euid ?? null
  return uid === 0 ? session_result('system-builtin-root') : disabled_result('needs-system-manager', SYSTEM_HINT)
}
export const decide_manager = (raw, context = {}) => {
  const normalized = normalize(raw)
  if (!normalized.ok) return { manager: null, disabled: true, reason: 'invalid-definition', hint: null, errors: normalized.errors }
  const definition = normalized.definition
  if (context.enabled === false || context.mode === 'disabled') return disabled_result('disabled')
  if (definition.kind === 'inproc') return result('in-server', 'inproc')
  if (context.mode === 'inherit') return host_result('inherit')
  if (foreign(context)) return host_result('foreign')
  const managed_by = managed_by_of(context)
  if (managed_by === 'session') return session_result('managed-by-session')
  const state = systemd_state(definition, context)
  if (managed_by === 'systemd') {
    if (state.loaded) return systemd_result('managed-by-systemd')
    return definition.scope === 'system' ? system_fallback(context) : session_result('unit-missing')
  }
  if (state.reachable && state.loaded && state.enabled) return systemd_result('systemd')
  if (definition.scope === 'system') return system_fallback(context)
  if (!state.reachable) return session_result('no-systemd')
  return session_result(state.loaded ? 'unit-not-enabled' : 'unit-missing')
}
