import { normalize } from '../../src/service/definition.js'
import { SYSTEM_HINT } from '../../src/service/privileges.js'
import { has } from './collection.js'
import { is_enabled_state } from './states.js'
const MANAGED_BY = Object.freeze(['auto', 'systemd', 'session'])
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
  if (typeof value === 'string') return is_enabled_state(value)
  return has(value, unit)
}
const scope_key_of = (definition) => definition.scope === 'system' ? 'system' : 'user'
const nested_systemd = (context, scope_key) => {
  const nested = context.systemd?.[scope_key]
  return nested !== null && typeof nested === 'object' ? nested : context.systemd ?? {}
}
const scoped_reachable = (context, source, scope_key) => {
  const reach_map = context.systemd_reachable_by_scope ?? source.reachable_by_scope ?? null
  const scoped = reach_map !== null && typeof reach_map === 'object' && Object.hasOwn(reach_map, scope_key)
    ? reach_map[scope_key] === true
    : null
  return scoped !== null ? scoped : context.systemd_reachable ?? source.reachable ?? false
}
const loaded_flag_of = (context, source, unit) => context.unit_loaded ?? source.loaded ?? source.units?.[unit]?.loaded
const loaded_of = (context, source, unit) => {
  const flag = loaded_flag_of(context, source, unit)
  if (flag !== undefined && flag !== null) return flag === true
  return has(context.systemd_units, unit) || has(source.units, unit)
}
const enabled_explicit_of = (context, source, unit) =>
  context.unit_enabled ?? source.enabled ?? source.units?.[unit]?.enabled ?? context.systemd_enabled
const enabled_of = (context, source, unit, loaded) => {
  const explicit = enabled_explicit_of(context, source, unit)
  return explicit === undefined || explicit === null ? loaded : enabled_value(explicit, unit) === true
}
const systemd_state = (definition, context) => {
  const unit = unit_name(definition.name)
  const scope_key = scope_key_of(definition)
  const source = nested_systemd(context, scope_key)
  const loaded = loaded_of(context, source, unit)
  return {
    reachable: scoped_reachable(context, source, scope_key),
    loaded,
    enabled: enabled_of(context, source, unit, loaded),
  }
}
const result = (manager, reason, extra = {}) => ({ manager, disabled: false, reason, hint: null, ...extra })
const session_result = (reason) => result('session', reason)
const systemd_result = (reason) => result('systemd', reason)
const host_result = (reason) => result('host', reason, { observe: true })
const disabled_result = (reason, hint = null) => ({ manager: null, disabled: true, reason, hint })
const invalid_result = (normalized) => ({
  manager: null,
  disabled: true,
  reason: 'invalid-definition',
  hint: null,
  errors: normalized.errors,
})
const system_fallback = (context) => {
  const uid = context.uid ?? context.euid ?? null
  return uid === 0 ? session_result('system-builtin-root') : disabled_result('needs-system-manager', SYSTEM_HINT)
}
const explicit_result = (definition, context) => {
  if (context.enabled === false || context.mode === 'disabled') return disabled_result('disabled')
  if (definition.kind === 'inproc') return result('in-server', 'inproc')
  if (context.mode === 'inherit') return host_result('inherit')
  if (foreign(context)) return host_result('foreign')
  return null
}
const forced_systemd_result = (definition, context, state) => {
  if (state.loaded) return systemd_result('managed-by-systemd')
  return definition.scope === 'system' ? system_fallback(context) : session_result('unit-missing')
}
const auto_systemd_result = (definition, context, state) => {
  if (state.reachable && state.loaded && state.enabled) return systemd_result('systemd')
  if (definition.scope === 'system') return system_fallback(context)
  if (!state.reachable) return session_result('no-systemd')
  return session_result(state.loaded ? 'unit-not-enabled' : 'unit-missing')
}
const managed_result = (definition, context, managed_by) => {
  if (managed_by === 'session') return session_result('managed-by-session')
  const state = systemd_state(definition, context)
  return managed_by === 'systemd'
    ? forced_systemd_result(definition, context, state)
    : auto_systemd_result(definition, context, state)
}
export const decide_manager = (raw, context = {}) => {
  const normalized = normalize(raw)
  if (!normalized.ok) return invalid_result(normalized)
  const definition = normalized.definition
  const decided = explicit_result(definition, context)
  if (decided !== null) return decided
  return managed_result(definition, context, managed_by_of(context))
}
