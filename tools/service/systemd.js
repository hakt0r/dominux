import { env } from 'rt:io'
import { normalize } from '../../src/service/definition.js'
import { attempt } from '../../src/async.js'
import { OUTPUT, runner_of } from './command.js'
import { print_of } from './output.js'
import { is_enabled_state } from './states.js'
const RUNNING_STATES = new Set(['running', 'starting', 'degraded', 'initializing'])
const sys_root = (options = {}) => options.sys_root ?? options.root ?? ''
const use_sudo = (options, root) =>
  options.sudo === true || (options.sudo !== false && (root === '' || root === '/') && options.uid !== 0)
const tool_argv = (tool, scope, args, options = {}) => {
  if (scope !== 'system') return [tool, '--user', ...args]
  const root = sys_root(options)
  return use_sudo(options, root) ? ['sudo', tool, ...args] : [tool, ...args]
}
const user_unit_dir = (options) => {
  if (typeof options.unit_dir === 'string') return options.unit_dir
  const home = options.home ?? env('HOME') ?? '/'
  const config = options.xdg_config_home ?? env('XDG_CONFIG_HOME')
  return config !== null && config !== undefined && config !== ''
    ? `${config}/systemd/user`
    : `${home}/.config/systemd/user`
}
export const unit_dir = (scope = 'user', options = {}) =>
  scope === 'system' ? `${sys_root(options)}/etc/systemd/system` : user_unit_dir(options)
export const unit_name = (name, kind = 'service', options = {}) =>
  `${name === 'dominux' ? 'dominux' : `dominux-${name}`}${options.template === true ? '@' : ''}.${kind}`
export const unit_path = (name, scope = 'user', kind = 'service', options = {}) => {
  const filename = String(name).includes('.') ? String(name) : unit_name(name, kind, options)
  return `${unit_dir(scope, options)}/${filename}`
}
export const systemctl_argv = (scope, args, options = {}) => tool_argv('systemctl', scope, args, options)
export const journalctl_argv = (scope, args, options = {}) => tool_argv('journalctl', scope, args, options)
const run_command = (options, argv) => attempt(() => runner_of(options)(argv, OUTPUT))
const number_of = (value) => {
  const parsed = Number.parseInt(String(value ?? ''), 10)
  return Number.isFinite(parsed) ? parsed : null
}
const parse_fields = (text) => {
  const fields = {}
  for (const line of String(text ?? '').split('\n')) {
    const index = line.indexOf('=')
    if (index > 0) fields[line.slice(0, index)] = line.slice(index + 1)
  }
  return fields
}
const state_of_text = (text) => {
  const fields = parse_fields(text)
  const activeState = fields.ActiveState ?? 'inactive'
  const loadState = fields.LoadState ?? 'not-found'
  return {
    id: fields.Id ?? null,
    description: fields.Description ?? null,
    loadState,
    activeState,
    subState: fields.SubState ?? 'dead',
    enabled: fields.UnitFileState ?? null,
    loaded: loadState === 'loaded',
    active: activeState === 'active',
    pid: number_of(fields.MainPID),
    exitCode: number_of(fields.ExecMainStatus),
    fragmentPath: fields.FragmentPath || null,
  }
}
export const reachable_state = async (scope, options = {}) => {
  const result = await run_command(options, systemctl_argv(scope, ['is-system-running'], options))
  if (result === null || result instanceof Error) return { reachable: false, state: 'unavailable' }
  const state = String(result.stdout ?? '').trim() || String(result.stderr ?? '').trim()
  return { reachable: RUNNING_STATES.has(state), state: state || 'unavailable' }
}
const reachable = async (scope, options = {}) => (await reachable_state(scope, options)).reachable
const status_record = (name, scope, state) => ({
  name: String(name).replace(/^dominux-/, '').replace(/\.service$/, ''),
  scope,
  manager: 'systemd',
  active: state.activeState,
  sub: state.subState,
  pid: state.pid,
  mainPid: state.pid,
  exitCode: state.exitCode,
  exitSignal: null,
  restarts: 0,
  lastError: null,
  ready: state.active,
  healthy: null,
  sockets: [],
  unitPath: state.fragmentPath,
  loaded: state.loaded,
  enabled: state.enabled,
  description: state.description,
})
const unit_status = async (name, options = {}) => {
  const scope = options.scope ?? 'user'
  const filename = String(name).includes('.') ? String(name) : unit_name(name)
  const properties = 'LoadState,ActiveState,SubState,UnitFileState,MainPID,ExecMainStatus,FragmentPath,Id,Description'
  const result = await run_command(
    options,
    systemctl_argv(scope, ['show', `--property=${properties}`, filename], options),
  )
  if (result === null || result instanceof Error || result.success === false) return null
  const state = state_of_text(result.stdout)
  if (
    state.id === null && state.loadState === 'not-found' && state.activeState === 'inactive' && result.stdout === ''
  ) {
    return null
  }
  return status_record(name, scope, state)
}
export const call_systemctl = async (scope, args, options = {}) => {
  const argv = systemctl_argv(scope, args, options)
  if (options.dryRun === true) {
    print_of(options)(`would: ${argv.join(' ')}`)
    return { ok: true, argv, result: null }
  }
  const result = await run_command(options, argv)
  const ok = result !== null && !(result instanceof Error) && result.success === true
  if (!ok && typeof options.on_error === 'function') options.on_error(argv, result)
  return { ok, argv, result }
}
const systemctl = async (scope, args, options = {}) => (await call_systemctl(scope, args, options)).ok
const unit_target = (name) => (String(name).includes('.') ? String(name) : unit_name(name))
const unit_action = (verb) => (name, options = {}) =>
  systemctl(options.scope ?? 'user', [verb, unit_target(name)], options)
export const enable_unit = (name, options = {}) =>
  systemctl(options.scope ?? 'user', ['enable', unit_target(name)], options)
export const disable_unit = (name, options = {}) =>
  systemctl(options.scope ?? 'user', ['disable', unit_target(name)], options)
export const start_unit = unit_action('start')
export const stop_unit = unit_action('stop')
export const restart_unit = unit_action('restart')
const is_enabled = (status) => {
  if (status?.enabled === null || status?.enabled === undefined) return status?.loaded === true
  return is_enabled_state(status.enabled)
}
const loaded_unit = async (definition, scope, options, is_reachable) => {
  if (!is_reachable) return { loaded: false, enabled: false, status: null }
  const status = await unit_status(definition.name, { ...options, scope })
  return { loaded: status?.loaded === true, enabled: is_enabled(status), status }
}
const scope_of = (definition) => definition.scope === 'system' ? 'system' : 'user'
const entry_scope = (entry) => {
  const definition = normalize(entry).definition ?? entry
  return (definition?.scope ?? 'session') === 'system' ? 'system' : 'user'
}
export const probe_definitions = async (definitions = [], options = {}) => {
  const scopes = new Set(definitions.map(entry_scope))
  const reachable_by_scope = {}
  for (const scope of scopes) reachable_by_scope[scope] = await reachable(scope, options)
  const units = new Set()
  const enabled = new Set()
  for (const entry of definitions) {
    const normalized = normalize(entry)
    if (!normalized.ok) continue
    const definition = normalized.definition
    const scope = scope_of(definition)
    if (!reachable_by_scope[scope]) continue
    const state = await loaded_unit(definition, scope, options, reachable_by_scope[scope])
    if (state.loaded) units.add(unit_name(definition.name))
    if (state.loaded && state.enabled) enabled.add(unit_name(definition.name))
  }
  return {
    systemd_reachable: Object.values(reachable_by_scope).some(Boolean),
    systemd_reachable_by_scope: reachable_by_scope,
    systemd_units: units,
    systemd_enabled: enabled,
  }
}
