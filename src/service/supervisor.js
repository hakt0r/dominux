import { scope_roots, service_environment } from './settings.js'
import { serialize_services, write_services } from './state.js'
import { rotate_if_large, write_line } from './log.js'
import {
  describe_status,
  kill_child,
  real_clock,
  settle_status,
  spawn_process,
  stop_child,
  sweep_cgroup,
} from './process.js'
import { default_ensure, default_probe, result_code } from './supervisor-support.js'
import { parse_notify, sanitize_status } from './notify.js'
import { release_service_links } from './supervisor-sockets.js'
import { create_supervisor_control } from './supervisor-control.js'
import { create_cgroup } from './cgroup.js'
import { create_event_hub, transitions_of } from './events.js'
import { probe_definition_health } from './health.js'
import { create_dbus_probe } from './dbus-probe.js'
import { the_error, the_null } from '../async.js'
import { create_entry, required_names_of } from './supervisor-entry.js'
import { active_patch_of, failed_patch_of } from './supervisor-patches.js'
import { create_timer_runtime } from './supervisor-timers.js'
import { create_cgroup_runtime } from './supervisor-cgroup.js'
import { create_poll_runtime } from './supervisor-poll.js'
import { create_control_runtime, create_manager_runtime } from './supervisor-endpoints.js'
import { create_exit_handler } from './supervisor-exit.js'
import { create_lifecycle } from './supervisor-lifecycle.js'
const KILL_SETTLE_MS = 2000
export { result_code }
export const create_supervisor = (plan, options = {}) => {
  const clock = options.clock ?? real_clock,
    roots = options.roots ?? scope_roots({ scope: options.scope, session_id: options.session_id })
  const session = options.session ?? options.session_id ?? roots.session_id ?? null,
    base_env = options.base_env ?? {},
    custom_probe = options.probe ?? {}
  const spawn = options.spawn ?? spawn_process,
    send_kill = options.kill ?? kill_child,
    ensure = options.ensure_dir ?? default_ensure
  const rotate_log = options.rotate_log === false ? null : options.rotate_log ?? ((path) => rotate_if_large(path))
  const write_state = options.write_state ??
    ((doc) => write_services(options.state_file ?? `${roots.runtime}/services.json`, doc))
  const cgroup_sweep = options.cgroup_sweep ?? sweep_cgroup, sweep = options.sweep !== false
  const cgroup_factory = options.cgroup_factory ?? (options.cgroup === false ? null : create_cgroup),
    cgroup_options = options.cgroup_options ?? {}
  const privilege_options = options.privilege_options ??
    { uid: options.uid, identity: options.identity, setpriv: options.setpriv, which: options.which, stat: options.stat }
  const prestarted = options.prestarted ?? {},
    on_state = options.on_state ?? null,
    events = options.events ?? create_event_hub()
  const health_checks = options.health_checks ?? null,
    health_connect = options.health_connect === true,
    manager_options = options.manager === true
      ? { address: `unix:path=${roots.runtime}/bus` }
      : (typeof options.manager === 'object' && options.manager !== null ? options.manager : null)
  const dbus_probe = typeof custom_probe.dbus_name === 'function' ? null : create_dbus_probe({
    roots,
    session_address: options.session_bus_address ?? manager_options?.address ?? null,
    timeout: options.dbus_probe_timeout_ms,
    connect: options.dbus_connect,
    env: options.dbus_env,
  })
  const watch_probe = (entry, context) => {
    if (typeof custom_probe.watch === 'function') return custom_probe.watch(entry, context)
    const ready = entry.definition.ready
    if (
      dbus_probe !== null && typeof dbus_probe.watch_name === 'function' &&
      (ready === 'dbus-name' || (typeof ready === 'string' && ready.startsWith('dbus-name:')))
    ) {
      return dbus_probe.watch_name(context.name, context.bus ?? 'session', context.onChange)
    }
    return default_probe.watch(entry, context)
  }
  const probe = {
    ...default_probe,
    ...custom_probe,
    ...(dbus_probe === null ? {} : { dbus_name: dbus_probe.dbus_name }),
    watch: watch_probe,
  }
  const coordinator_log = options.coordinator_log ?? null
  const resolve_env = options.resolve_env ??
    ((unit) => ({
      env: service_environment(unit.definition, roots, { session_id: session, base_env }),
      unset: options.base_unset ?? [],
    }))
  const ready_context = { clock, probe, roots },
    order = Array.isArray(plan?.order) ? [...plan.order] : [],
    plan_units = plan?.units ?? {}
  const required_names = required_names_of(plan_units),
    entries = new Map(order.map((name) => [name, create_entry(name, plan_units, required_names)]))
  let stopping = false
  let stop_promise = null
  let end_result = null
  let resolve_end = null
  const end_promise = new Promise((resolve) => {
    resolve_end = resolve
  })
  let write_chain = Promise.resolve()
  const snapshot = () => Object.fromEntries([...entries.entries()].map(([name, entry]) => [name, { ...entry.record }]))
  const state_doc = () =>
    serialize_services({ session, manager: options.manager ?? 'session', records: snapshot(), now: clock.now() })
  const commit = () => {
    const doc = state_doc()
    write_chain = write_chain.then(() => write_state(doc)).catch(the_error)
    return write_chain
  }
  const flush = () => write_chain.then(the_null), now_seconds = () => Math.floor(clock.now() / 1000)
  const set_record = (entry, patch) => {
    const previous = { ...entry.record }
    Object.assign(entry.record, patch)
    const next = { ...entry.record }
    if (typeof on_state === 'function') on_state(next, entry.name)
    for (const event of transitions_of(previous, next)) events.emit(event)
    commit()
  }
  const failed_health = (
    entry,
  ) => (entry.definition?.health === null || entry.definition?.health === undefined ? null : false)
  const healthy_for = async (entry) => {
    if (entry.definition?.health === null || entry.definition?.health === undefined) return null
    const record = { ...entry.record }
    return Promise.resolve()
      .then(() =>
        probe_definition_health(entry.definition, { roots, record, checks: health_checks, connect: health_connect })
      )
      .catch(the_error)
      .then((value) => (value instanceof Error ? null : value))
  }
  const write_failure = (entry, status) => {
    if (coordinator_log === null) return null
    return write_line(coordinator_log, 'error', 'dominux', `${entry.name} exited (${describe_status(status)})`)
  }
  const resolve_end_once = (result) => {
    if (end_result !== null) return
    end_result = result
    if (resolve_end !== null) resolve_end(result)
  }
  const requires_failed = (entry) => {
    const requires = Array.isArray(entry.unit.deps?.requires) ? entry.unit.deps.requires : []
    return requires.some((name) => entries.get(name)?.record.active === 'failed')
  }
  const is_stopping_entry = (entry) => stopping || entry.stopping
  const { clear_timer, clear_timers, arm_watchdog } = create_timer_runtime({
    clock,
    on_watchdog_timeout: (entry, reason) => fail_runtime(entry, reason),
  })
  const { begin: begin_cgroup, release: release_cgroup, track_pid: track_cgroup_pid } = create_cgroup_runtime({
    cgroup_factory,
    cgroup_options,
    sweep,
  })
  const terminate_child = (entry) => {
    const child = entry.child
    if (child === null) return Promise.resolve(entry.exit_status)
    const options = {
      clock,
      status: entry.status ?? settle_status(child),
      kill: send_kill,
      signal: entry.definition.killSignal ?? 'SIGTERM',
      timeoutMs: Math.round(entry.definition.stopTimeoutSec * 1000),
      killTimeoutMs: KILL_SETTLE_MS,
    }
    return stop_child(child, options)
  }
  const activate = async (entry) => {
    entry.active_since = clock.now()
    set_record(entry, active_patch_of(now_seconds()))
    const healthy = await healthy_for(entry)
    if (healthy !== entry.record.healthy) set_record(entry, { healthy })
    arm_watchdog(entry)
    await commit()
  }
  const fail_runtime = async (entry, reason) => {
    entry.stopping = true
    clear_timers(entry)
    const status = await terminate_child(entry)
    entry.child = null
    entry.exit_status = status
    await release_service_links(entry, options)
    await release_cgroup(entry)
    set_record(entry, failed_patch_of(reason, status, failed_health(entry)))
    await commit()
  }
  const reset_stable_history = (entry) => {
    const stable_ms = Math.round(Number(entry.definition.stableSec ?? 60) * 1000)
    if (entry.active_since !== null && clock.now() - entry.active_since >= stable_ms) entry.start_history = []
  }
  const start_limit_hit = (entry) => {
    const window_ms = Math.round(Number(entry.definition.startLimit?.intervalSec ?? 10) * 1000),
      cutoff = clock.now() - window_ms
    entry.start_history = entry.start_history.filter((stamp) => stamp > cutoff)
    return entry.start_history.length >= Number(entry.definition.startLimit?.count ?? 5)
  }
  const lifecycle = create_lifecycle({
    clock,
    roots,
    options,
    ensure,
    spawn,
    resolve_env,
    rotate_log,
    privilege_options,
    prestarted,
    ready_context,
    set_record,
    commit,
    failed_health,
    now_seconds,
    is_stopping: () => stopping,
    requires_failed,
    begin_cgroup,
    release_cgroup,
    track_cgroup_pid,
    clear_timers,
    terminate_child,
    release_links: (entry) => release_service_links(entry, options),
    resolve_end_once,
    activate,
    ensure_poll: (entry) => ensure_poll_loop(entry),
    on_child_exit: (entry, child, status) => handle_exit(entry, child, status),
  })
  const { start_unit, restart_spawn, stop_entry } = lifecycle
  const handle_exit = create_exit_handler({
    clock,
    is_stopping_entry,
    clear_timers,
    clear_timer,
    release_links: (entry) => release_service_links(entry, options),
    set_record,
    commit,
    resolve_end_once,
    start_limit_hit,
    restart_spawn,
    write_failure,
    failed_health,
    reset_stable_history,
  })
  const apply_notify = (entry, text) => {
    if (entry === undefined || entry.definition === null) return false
    const fields = parse_notify(text)
    if (fields.STATUS !== undefined) set_record(entry, { status: sanitize_status(fields.STATUS) })
    if (fields.STOPPING === '1') set_record(entry, { sub: 'stopping' })
    if (fields.WATCHDOG === '1') arm_watchdog(entry)
    if (fields.READY === '1') {
      entry.notify_ready = true
      if (entry.ready_resolve !== null) entry.ready_resolve(fields)
    }
    return true
  }
  const notify = (name, text) => apply_notify(entries.get(name), text)
  const poll = create_poll_runtime({
    entries,
    options,
    is_stopping: () => stopping,
    get_manager: () => manager_runtime.current(),
    apply_notify,
    start_unit,
  })
  const { poll_once, stop_poll_loop, schedule_poll, ensure_poll_loop } = poll
  const control_api = create_supervisor_control({ entries, snapshot, start_unit, stop_entry, roots, options })
  const control_runtime = create_control_runtime({ control_api, roots, options })
  const manager_runtime = create_manager_runtime({
    manager_options,
    control_api,
    events,
    is_stopping: () => stopping,
    on_attached: () => schedule_poll(),
  })
  const stop_all = async () => {
    await stop_poll_loop()
    await manager_runtime.stop()
    if (dbus_probe !== null) await Promise.resolve().then(() => dbus_probe.close()).catch(the_error)
    for (const name of [...order].reverse()) {
      const entry = entries.get(name)
      if (entry !== undefined) await stop_entry(entry)
    }
    await control_runtime.stop()
    if (sweep) await Promise.resolve().then(() => cgroup_sweep('SIGKILL')).catch(the_error)
    return end_result ?? { stopped: true, reason: 'stop', unit: null, status: null }
  }
  const stop = (reason = 'stop') => {
    if (stop_promise !== null) return stop_promise
    stopping = true
    for (const entry of entries.values()) clear_timers(entry)
    resolve_end_once({ stopped: true, reason, unit: null, status: null })
    stop_promise = stop_all()
    return stop_promise
  }
  const start = async () => {
    if (options.control !== false) await control_runtime.ensure()
    const early = manager_options !== null && (manager_options.bus !== undefined && manager_options.bus !== null)
    if (early) await manager_runtime.ensure()
    const failed = []
    for (const name of order) {
      if (stopping || end_result !== null) break
      const entry = entries.get(name)
      if (entry === undefined) continue
      const ok = await start_unit(entry)
      if (!ok) failed.push(name)
    }
    await commit()
    if (manager_options !== null && manager_runtime.current() === null && manager_runtime.error() === null) {
      await manager_runtime.ensure()
    }
    return { ok: failed.length === 0, failed }
  }
  const run = async (run_options = {}) => {
    const started = await start()
    if (typeof run_options.on_started === 'function') await run_options.on_started({ supervisor: api, started })
    await end_promise
    const result = await stop()
    await flush()
    return result
  }
  const api = {
    start,
    stop,
    wait: () => end_promise,
    run,
    notify,
    flush,
    snapshot,
    state_doc,
    control: control_api,
    control_server: () => control_runtime.server(),
    control_error: () => control_runtime.error(),
    events,
    subscribe: (listener) => events.subscribe(listener),
    manager: () => manager_runtime.current(),
    manager_error: () => manager_runtime.error(),
    poll: poll_once,
    records: snapshot,
    entries: () => new Map(entries),
  }
  return api
}
