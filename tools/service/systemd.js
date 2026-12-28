import { env } from 'rt:io'
import { run as default_run } from '../cli/exec.js'
import { normalize } from '../../src/service/definition.js'

const the_error = (error) => error
const RUNNING_STATES = new Set(['running', 'starting', 'degraded', 'initializing'])
const ENABLED_STATES = new Set(['enabled', 'enabled-runtime', 'static', 'alias', 'indirect', 'generated'])

export const scope_of = (definition) => ((definition?.scope ?? 'session') === 'system' ? 'system' : 'user')

const sys_root = (options = {}) => options.sys_root ?? options.root ?? ''

export const unit_dir = (scope = 'user', options = {}) => {
  if (scope === 'system') return `${sys_root(options)}/etc/systemd/system`
  if (typeof options.unit_dir === 'string') return options.unit_dir
  const home = options.home ?? env('HOME') ?? '/'
  const config = options.xdg_config_home ?? env('XDG_CONFIG_HOME')
  return config !== null && config !== undefined && config !== '' ? `${config}/systemd/user` : `${home}/.config/systemd/user`
}

export const unit_name = (name, kind = 'service', options = {}) => {
  const base = name === 'dominux' ? 'dominux' : `dominux-${name}`
  return `${base}${options.template === true ? '@' : ''}.${kind}`
}

export const unit_path = (name, scope = 'user', kind = 'service', options = {}) => {
  const filename = String(name).includes('.') ? String(name) : unit_name(name, kind, options)
  return `${unit_dir(scope, options)}/${filename}`
}

export const systemctl_argv = (scope, args, options = {}) => {
  if (scope !== 'system') return ['systemctl', '--user', ...args]
  const root = sys_root(options)
  const use_sudo = options.sudo === true || (options.sudo !== false && (root === '' || root === '/') && options.uid !== 0)
  return use_sudo ? ['sudo', 'systemctl', ...args] : ['systemctl', ...args]
}

export const journalctl_argv = (scope, args, options = {}) => {
  if (scope !== 'system') return ['journalctl', '--user', ...args]
  const root = sys_root(options)
  const use_sudo = options.sudo === true || (options.sudo !== false && (root === '' || root === '/') && options.uid !== 0)
  return use_sudo ? ['sudo', 'journalctl', ...args] : ['journalctl', ...args]
}

const runner_of = (options) => options.run ?? default_run
const output_options = { stdout: { encoding: 'utf8' }, stderr: { encoding: 'utf8' } }

const attempt = (options, argv) =>
  Promise.resolve().then(() => runner_of(options)(argv, output_options)).catch(the_error)

const number_of = (value) => {
  const parsed = Number.parseInt(String(value ?? ''), 10)
  return Number.isFinite(parsed) ? parsed : null
}

export const state_of_text = (text) => {
  const fields = {}
  for (const line of String(text ?? '').split('\n')) {
    const index = line.indexOf('=')
    if (index <= 0) continue
    fields[line.slice(0, index)] = line.slice(index + 1)
  }
  const activeState = fields.ActiveState ?? 'inactive'
  const subState = fields.SubState ?? 'dead'
  const loadState = fields.LoadState ?? 'not-found'
  const enabled = fields.UnitFileState ?? null
  return {
    id: fields.Id ?? null,
    description: fields.Description ?? null,
    loadState,
    activeState,
    subState,
    enabled,
    loaded: loadState === 'loaded',
    active: activeState === 'active',
    pid: number_of(fields.MainPID),
    exitCode: number_of(fields.ExecMainStatus),
    fragmentPath: fields.FragmentPath || null,
  }
}

export const reachable_state = async (scope, options = {}) => {
  const argv = systemctl_argv(scope, ['is-system-running'], options)
  const result = await attempt(options, argv)
  if (result === null || result instanceof Error) return { reachable: false, state: 'unavailable' }
  const state = String(result.stdout ?? '').trim() || String(result.stderr ?? '').trim()
  return { reachable: RUNNING_STATES.has(state), state: state || 'unavailable' }
}

export const reachable = async (scope, options = {}) => (await reachable_state(scope, options)).reachable
export const available = reachable
export const is_available = reachable

export const unit_status = async (name, options = {}) => {
  const scope = options.scope ?? 'user'
  const filename = String(name).includes('.') ? String(name) : unit_name(name, 'service')
  const properties = 'LoadState,ActiveState,SubState,UnitFileState,MainPID,ExecMainStatus,FragmentPath,Id,Description'
  const argv = systemctl_argv(scope, ['show', `--property=${properties}`, filename], options)
  const result = await attempt(options, argv)
  if (result === null || result instanceof Error || result.success === false) return null
  const state = state_of_text(result.stdout)
  if (state.id === null && state.loadState === 'not-found' && state.activeState === 'inactive' && result.stdout === '') return null
  return {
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
  }
}

export const unit_file_state = async (name, options = {}) => {
  const scope = options.scope ?? 'user'
  const filename = String(name).includes('.') ? String(name) : unit_name(name, 'service')
  const argv = systemctl_argv(scope, ['is-enabled', filename], options)
  const result = await attempt(options, argv)
  if (result === null || result instanceof Error) return null
  const state = String(result.stdout ?? '').trim()
  return state === '' ? null : state
}

export const call_systemctl = async (scope, args, options = {}) => {
  const argv = systemctl_argv(scope, args, options)
  if (options.dryRun === true) {
    ;(options.print ?? console.log)(`would: ${argv.join(' ')}`)
    return { ok: true, argv, result: null }
  }
  const result = await attempt(options, argv)
  const ok = result !== null && !(result instanceof Error) && result.success === true
  if (!ok && typeof options.on_error === 'function') options.on_error(argv, result)
  return { ok, argv, result }
}

export const systemctl = async (scope, args, options = {}) =>
  (await call_systemctl(scope, args, options)).ok

export const enable_unit = (name, options = {}) => {
  const scope = options.scope ?? 'user'
  const filename = String(name).includes('.') ? String(name) : unit_name(name, 'service')
  return systemctl(scope, ['enable', filename], options)
}

export const disable_unit = (name, options = {}) => {
  const scope = options.scope ?? 'user'
  const filename = String(name).includes('.') ? String(name) : unit_name(name, 'service')
  return systemctl(scope, ['disable', filename], options)
}

export const daemon_reload = (scope, options = {}) => systemctl(scope, ['daemon-reload'], options)
export const start_unit = (name, options = {}) => systemctl(options.scope ?? 'user', ['start', String(name).includes('.') ? String(name) : unit_name(name, 'service')], options)
export const stop_unit = (name, options = {}) => systemctl(options.scope ?? 'user', ['stop', String(name).includes('.') ? String(name) : unit_name(name, 'service')], options)
export const restart_unit = (name, options = {}) => systemctl(options.scope ?? 'user', ['restart', String(name).includes('.') ? String(name) : unit_name(name, 'service')], options)
export const unit_state = state_of_text

const loaded_unit = async (definition, scope, options, is_reachable) => {
  if (!is_reachable) return { loaded: false, enabled: false, status: null }
  const status = await unit_status(definition.name, { ...options, scope })
  return {
    loaded: status?.loaded === true,
    enabled: status?.enabled === null || status?.enabled === undefined ? status?.loaded === true : ENABLED_STATES.has(status.enabled),
    status,
  }
}

export const probe_definitions = async (definitions = [], options = {}) => {
  const scopes = new Set(definitions.map((entry) => scope_of(normalize(entry).definition ?? entry)))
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
