import { env } from 'rt:io'
import { onSignal, SIG } from 'rt:os'
import { effect } from 'rt:signals'
import { STATE_DIR } from '../cli/paths.js'
import { flag_set } from '../cli/layout.js'
import { spawn_shell, pump } from '../session/children.js'
import { spawn_activated } from '../../src/backend/sock.js'
import { create_supervisor, result_code } from '../../src/service/supervisor.js'
import { scope_roots, service_environment } from '../../src/service/settings.js'
import { LOG } from '../session/report.js'
import { session_label } from './runtime.js'

const the_error = (error) => error

export const PROMPT_STOP_SEC = 0.3
const PROMPT_UNITS = new Set(['bar', 'launcher'])

const shell_safe = /^[\w@%+=:,./-]+$/

const shell_join = (parts) =>
  parts.map((part) => (shell_safe.test(part) ? part : `'${String(part).replace(/'/g, `'\\''`)}'`)).join(' ')

const shim_env_of = (shim_path, base) => {
  if (typeof shim_path !== 'string' || shim_path === '') return {}
  const dir = shim_path.replace(/\/[^/]*$/, '')
  const previous = base?.LD_LIBRARY_PATH
  return { DOMINUX_SHIM: shim_path, LD_LIBRARY_PATH: previous ? `${dir}:${previous}` : dir }
}

const unset_argv = (argv, unset) =>
  unset.length === 0 ? argv : ['env', ...unset.flatMap((key) => ['-u', key]), ...argv]

const spawn_with_fds = async (unit, context) => {
  const argv = Array.isArray(unit.argv) ? unit.argv.map(String) : null
  if (argv === null || argv.length === 0) return new Error('activated service has no argv')
  const child = await Promise.resolve()
    .then(() => spawn_activated({
      argv: unset_argv(argv, context.unset ?? []),
      env: context.env ?? {},
      cwd: context.cwd ?? '',
      fds: context.fds ?? [],
    }))
    .catch(the_error)
  if (child instanceof Error) return child
  pump(child.stdout, context.log_file).catch(the_error)
  pump(child.stderr, context.log_file).catch(the_error)
  return child
}

export const session_spawn = async (unit, context) => {
  if (Array.isArray(context.fds) && context.fds.length > 0) return spawn_with_fds(unit, context)
  const line = unit.shell ?? shell_join(unit.argv ?? [])
  if (line === '') return new Error('service has no command')
  const child = spawn_shell(line, { set: context.env, unset: context.unset }, { stdin: 'null', stdout: 'piped', stderr: 'piped' })
  pump(child.stdout, context.log_file).catch(the_error)
  pump(child.stderr, context.log_file).catch(the_error)
  return child
}

export const supervisor_pids = (supervisor) =>
  Object.values(supervisor.records()).map((record) => record.pid).filter((pid) => Number.isInteger(pid) && pid > 0)

const session_bus_address = (prepared, roots) => {
  const rows = prepared?.services?.rows ?? []
  const dbus = rows.find((row) => row?.name === 'dbus')
  if (dbus === undefined) return rows.length === 0 ? env('DBUS_SESSION_BUS_ADDRESS') : null
  if (dbus.manager === 'session') return `unix:path=${roots.runtime}/bus`
  if (dbus.mode === 'inherit' || dbus.manager === 'host') return env('DBUS_SESSION_BUS_ADDRESS')
  return null
}

const bounded_definition = (unit) =>
  unit?.definition === undefined
    ? unit
    : { ...unit, definition: { ...unit.definition, stopTimeoutSec: PROMPT_STOP_SEC } }

export const prompt_stops = (plan) => {
  if (plan?.units === undefined) return plan
  const units = Object.fromEntries(Object.entries(plan.units).map(([name, unit]) => [
    name,
    PROMPT_UNITS.has(name) ? bounded_definition(unit) : unit,
  ]))
  return { ...plan, units }
}

export const supervisor_for = ({ prepared, child_env, wm_env, bar_env, server_child, sweep, ...options }) => {
  const session_id = prepared.session_id ?? session_label(prepared.profile.name, prepared.display, prepared.seat ?? null)
  const roots = options.roots ?? scope_roots({ scope: 'session', session_id, state: options.state_dir ?? STATE_DIR })
  const shim = shim_env_of(prepared.shim_path, child_env?.set)
  const env_base = (name) => (name === 'bar' ? bar_env : name === 'wm' ? wm_env : child_env)
  const resolve_env = (unit) => {
    const base = env_base(unit.name)
    const service = service_environment(unit.definition, roots, { session_id })
    const extra = base?.set?.DOMINUX_SHIM !== undefined ? {} : shim
    return { env: { ...base.set, ...service, ...extra }, unset: base.unset ?? [] }
  }
  const address = options.bus_address ?? session_bus_address(prepared, roots)
  const manager = options.manager !== undefined
    ? options.manager
    : (typeof address === 'string' && address !== '' ? { address } : false)
  return create_supervisor(prompt_stops(prepared.services.plan), {
    scope: 'session',
    session_id,
    roots,
    resolve_env,
    spawn: options.spawn ?? session_spawn,
    prestarted: server_child === null || server_child === undefined ? {} : { server: server_child },
    sweep,
    coordinator_log: options.coordinator_log ?? LOG,
    state_file: options.state_file ?? `${roots.runtime}/services.json`,
    control_path: options.control_path,
    control: options.control,
    manager,
    health_checks: options.health_checks,
    health_connect: options.health_connect,
    events: options.events,
    clock: options.clock,
    probe: options.probe,
    on_state: options.on_state,
  })
}

export const supervise_session = async (supervisor, on_started) => {
  const interrupt = onSignal(SIG.SIGINT)
  const terminate = onSignal(SIG.SIGTERM)
  const stop_effect = effect(() => {
    if (interrupt.value > 0 || terminate.value > 0) supervisor.stop('signal')
  })
  const result = await Promise.resolve().then(() => supervisor.run({ on_started })).catch(the_error)
  stop_effect()
  interrupt.dispose?.()
  terminate.dispose?.()
  return result instanceof Error ? { stopped: false, reason: 'error', unit: null, status: null, error: result } : result
}

export const finish_supervisor = async (supervisor, result, flags) => {
  if (result.error !== undefined) {
    console.error(`dominux: ${result.error.message ?? result.error}`)
    return 1
  }
  return result_code(result, flag_set(flags, 'service'))
}
