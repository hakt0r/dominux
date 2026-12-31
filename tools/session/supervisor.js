import { env } from 'rt:io'
import { onSignal, SIG } from 'rt:os'
import { effect } from 'rt:signals'
import { STATE_DIR } from '../cli/paths.js'
import { flag_set } from '../cli/layout.js'
import { pump, spawn_shell } from '../session/children.js'
import { shell_join } from './plan.js'
import { spawn_activated } from '../../src/backend/sock.js'
import { create_supervisor, result_code } from '../../src/service/supervisor.js'
import { scope_roots, service_environment } from '../../src/service/settings.js'
import { attempt, the_error } from '../../src/async.js'
import { LOG } from '../session/report.js'
import { session_label } from './runtime.js'
export const PROMPT_STOP_SEC = 0.3
const PROMPT_UNITS = new Set(['bar', 'launcher'])
const shim_env_of = (shim_path, base) => {
  if (typeof shim_path !== 'string' || shim_path === '') return {}
  const dir = shim_path.replace(/\/[^/]*$/, '')
  const previous = base?.LD_LIBRARY_PATH
  return { DOMINUX_SHIM: shim_path, LD_LIBRARY_PATH: previous ? `${dir}:${previous}` : dir }
}
const unset_argv = (argv, unset) => unset.length === 0 ? argv : ['env', ...unset.flatMap((key) => ['-u', key]), ...argv]
const pump_streams = (child, log_file) => {
  pump(child.stdout, log_file).catch(the_error)
  pump(child.stderr, log_file).catch(the_error)
}
const spawn_activated_child = (argv, context) =>
  attempt(() =>
    spawn_activated({
      argv: unset_argv(argv, context.unset ?? []),
      env: context.env ?? {},
      cwd: context.cwd ?? '',
      fds: context.fds ?? [],
    })
  )
const spawn_with_fds = async (unit, context) => {
  const argv = Array.isArray(unit.argv) ? unit.argv.map(String) : null
  if (argv === null || argv.length === 0) return new Error('activated service has no argv')
  const child = await spawn_activated_child(argv, context)
  if (child instanceof Error) return child
  pump_streams(child, context.log_file)
  return child
}
export const session_spawn = async (unit, context) => {
  if (Array.isArray(context.fds) && context.fds.length > 0) return spawn_with_fds(unit, context)
  const line = unit.shell ?? shell_join(unit.argv ?? [])
  if (line === '') return new Error('service has no command')
  const options = { stdin: 'null', stdout: 'piped', stderr: 'piped' }
  const child = spawn_shell(line, { set: context.env, unset: context.unset }, options)
  pump_streams(child, context.log_file)
  return child
}
export const supervisor_pids = (supervisor) =>
  Object.values(supervisor.records()).map((record) => record.pid).filter((pid) => Number.isInteger(pid) && pid > 0)
const dbus_row = (prepared) => (prepared?.services?.rows ?? []).find((row) => row?.name === 'dbus')
const session_bus_address = (prepared, roots) => {
  const rows = prepared?.services?.rows ?? []
  const dbus = dbus_row(prepared)
  if (dbus === undefined) return rows.length === 0 ? env('DBUS_SESSION_BUS_ADDRESS') : null
  if (dbus.manager === 'session') return `unix:path=${roots.runtime}/bus`
  if (dbus.mode === 'inherit' || dbus.manager === 'host') return env('DBUS_SESSION_BUS_ADDRESS')
  return null
}
const bounded_definition = (unit) =>
  unit?.definition === undefined
    ? unit
    : { ...unit, definition: { ...unit.definition, stopTimeoutSec: PROMPT_STOP_SEC } }
const bounded_unit = (name, unit) => (PROMPT_UNITS.has(name) ? bounded_definition(unit) : unit)
export const prompt_stops = (plan) => {
  if (plan?.units === undefined) return plan
  const units = Object.fromEntries(Object.entries(plan.units).map(([name, unit]) => [name, bounded_unit(name, unit)]))
  return { ...plan, units }
}
const shim_for = (prepared, child_env) => shim_env_of(prepared.shim_path, child_env?.set)
const base_env_for = (child_env, wm_env, bar_env) => (name) =>
  name === 'bar' ? bar_env : name === 'wm' ? wm_env : child_env
const unit_env = (unit, { session_id, roots, base_for, shim }) => {
  const base = base_for(unit.name)
  const service = service_environment(unit.definition, roots, { session_id })
  const extra = base?.set?.DOMINUX_SHIM !== undefined ? {} : shim
  return { env: { ...base.set, ...service, ...extra }, unset: base.unset ?? [] }
}
const manager_for = (address) => (typeof address === 'string' && address !== '' ? { address } : false)
const prestarted_for = (
  server_child,
) => (server_child === null || server_child === undefined ? {} : { server: server_child })
const supervisor_roots = (prepared, session_id, options) => {
  const roots = scope_roots({
    scope: 'session',
    session_id,
    state: options.state_dir ?? STATE_DIR,
    xdg_runtime_dir: options.runtime_dir ?? prepared.runtime_dir,
    uid: options.uid ?? prepared.uid,
  })
  if (typeof prepared.runtime !== 'string' || prepared.runtime === '') return roots
  return { ...roots, runtime: prepared.runtime }
}
export const supervisor_for = ({ prepared, child_env, wm_env, bar_env, server_child, sweep, ...options }) => {
  const session_id = prepared.session_id ??
    session_label(prepared.profile.name, prepared.display, prepared.seat ?? null)
  const roots = options.roots ?? supervisor_roots(prepared, session_id, options)
  const shim = shim_for(prepared, child_env)
  const base_for = base_env_for(child_env, wm_env, bar_env)
  const resolve_env = (unit) => unit_env(unit, { session_id, roots, base_for, shim })
  const address = options.bus_address ?? session_bus_address(prepared, roots)
  const manager = options.manager !== undefined ? options.manager : manager_for(address)
  return create_supervisor(prompt_stops(prepared.services.plan), {
    scope: 'session',
    session_id,
    roots,
    resolve_env,
    spawn: options.spawn ?? session_spawn,
    prestarted: prestarted_for(server_child),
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
const run_supervisor = (supervisor, on_started) => attempt(() => supervisor.run({ on_started }))
const watch_stop = (supervisor) => {
  const interrupt = onSignal(SIG.SIGINT)
  const terminate = onSignal(SIG.SIGTERM)
  const stop_effect = effect(() => {
    if (interrupt.value > 0 || terminate.value > 0) supervisor.stop('signal')
  })
  return () => {
    stop_effect()
    interrupt.dispose?.()
    terminate.dispose?.()
  }
}
const supervisor_error = (error) => ({ stopped: false, reason: 'error', unit: null, status: null, error })
export const supervise_session = async (supervisor, on_started) => {
  const cleanup = watch_stop(supervisor)
  const result = await run_supervisor(supervisor, on_started)
  cleanup()
  return result instanceof Error ? supervisor_error(result) : result
}
export const finish_supervisor = async (_supervisor, result, flags) => {
  if (result.error !== undefined) {
    console.error(`dominux: ${result.error.message ?? result.error}`)
    return 1
  }
  return result_code(result, flag_set(flags, 'service'))
}
