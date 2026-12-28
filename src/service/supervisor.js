import { scope_roots, service_environment, service_state_dir, service_runtime_dir, service_log_file } from './settings.js'
import { unit_record, serialize_services, write_services } from './state.js'
import { rotate_if_large, write_line } from './log.js'
import { real_clock, spawn_process, kill_child, settle_status, stop_child, sweep_cgroup, describe_status } from './process.js'
import { manager_of, fatal_of, backoff_delay, should_restart, default_probe, default_ensure, result_code } from './supervisor-support.js'
import { wait_until_ready } from './readiness.js'
import { parse_notify, sanitize_status } from './notify.js'
import { activation_environment, listener_fds } from './activation.js'
import {
  prepare_service_listeners, prepare_service_notify, drain_entry_notify, entry_triggered,
  close_service_links, release_service_links,
} from './supervisor-sockets.js'
import { create_supervisor_control } from './supervisor-control.js'
import { create_control_server } from './control.js'
import { create_cgroup } from './cgroup.js'
import { prepare_system_spawn } from './privileges.js'
import { create_event_hub, transitions_of } from './events.js'
import { probe_definition_health } from './health.js'
import { create_dbus_probe } from './dbus-probe.js'
import { attach_service_manager } from './manager/index.js'

const READY_POLL_MS = 100
const KILL_SETTLE_MS = 2000
const SERVICE_POLL_MS = 20
const the_error = (error) => error
const the_null = () => null

export { result_code }

const required_names_of = (plan_units) => {
  const required = new Set()
  for (const unit of Object.values(plan_units ?? {})) {
    for (const name of unit?.deps?.requires ?? []) required.add(name)
  }
  return required
}

const on_demand_of = (definition, name, required) => {
  const sockets = definition.sockets ?? []
  if (sockets.length === 0 || required.has(name)) return false
  return sockets.every((socket) => socket.activation === 'on-demand')
}

export const create_supervisor = (plan, options = {}) => {
  const clock = options.clock ?? real_clock
  const roots = options.roots ?? scope_roots({ scope: options.scope, session_id: options.session_id })
  const session = options.session ?? options.session_id ?? roots.session_id ?? null
  const base_env = options.base_env ?? {}
  const custom_probe = options.probe ?? {}
  const spawn = options.spawn ?? spawn_process
  const send_kill = options.kill ?? kill_child
  const ensure = options.ensure_dir ?? default_ensure
  const rotate_log = options.rotate_log === false ? null : options.rotate_log ?? ((path) => rotate_if_large(path))
  const write_state = options.write_state ?? ((doc) => write_services(options.state_file ?? `${roots.runtime}/services.json`, doc))
  const cgroup_sweep = options.cgroup_sweep ?? sweep_cgroup
  const sweep = options.sweep !== false
  const cgroup_factory = options.cgroup_factory ?? (options.cgroup === false ? null : create_cgroup)
  const cgroup_options = options.cgroup_options ?? {}
  const privilege_options = options.privilege_options ?? { uid: options.uid, identity: options.identity, setpriv: options.setpriv, which: options.which, stat: options.stat }
  const prestarted = options.prestarted ?? {}
  const on_state = options.on_state ?? null
  const events = options.events ?? create_event_hub()
  const health_checks = options.health_checks ?? null
  const health_connect = options.health_connect === true
  const manager_options = options.manager === true
    ? { address: `unix:path=${roots.runtime}/bus` }
    : (typeof options.manager === 'object' && options.manager !== null ? options.manager : null)
  const dbus_probe = typeof custom_probe.dbus_name === 'function'
    ? null
    : create_dbus_probe({
      roots,
      session_address: options.session_bus_address ?? manager_options?.address ?? null,
      timeout: options.dbus_probe_timeout_ms,
      connect: options.dbus_connect,
      env: options.dbus_env,
    })
  const probe = {
    ...default_probe,
    ...custom_probe,
    ...(dbus_probe === null ? {} : { dbus_name: dbus_probe.dbus_name }),
  }
  const coordinator_log = options.coordinator_log ?? null
  const probe_interval = options.probe_interval_ms ?? READY_POLL_MS
  const poll_interval = options.poll_interval_ms ?? SERVICE_POLL_MS
  const resolve_env = options.resolve_env ??
    ((unit) => ({ env: service_environment(unit.definition, roots, { session_id: session, base_env }), unset: options.base_unset ?? [] }))
  const ready_context = { clock, probe, roots, probe_interval }
  const order = Array.isArray(plan?.order) ? [...plan.order] : []
  const plan_units = plan?.units ?? {}
  const required_names = required_names_of(plan_units)
  const entries = new Map(order.map((name) => [name, make_entry(name)]))

  let stopping = false
  let stop_promise = null
  let end_result = null
  let resolve_end = null
  const end_promise = new Promise((resolve) => { resolve_end = resolve })
  let write_chain = Promise.resolve()
  let poll_timer = null
  let control_server = null
  let control_error = null
  let control_attempted = false
  let service_manager = null
  let manager_error = null

  function make_entry(name) {
    const unit = plan_units[name] ?? { name, definition: { name } }
    const definition = unit.definition ?? unit
    const manager = manager_of({ ...unit, definition })
    const record = unit_record(definition, {
      manager,
      active: manager === 'host' || manager === 'in-server' ? 'active' : 'inactive',
      sub: manager === 'host' || manager === 'in-server' ? 'running' : 'dead',
    })
    return {
      name,
      unit: { ...unit, name, definition },
      definition,
      manager,
      record,
      child: null,
      status: null,
      exit_status: null,
      stopping: false,
      activating: false,
      active_since: null,
      cancel_ready: null,
      ready_resolve: null,
      notify_ready: false,
      restart_timer: null,
      watchdog_timer: null,
      start_history: [],
      listeners: [],
      cgroup: null,
      cgroup_loading: null,
      notify_socket: null,
      external: false,
      on_demand: on_demand_of(definition, name, required_names),
    }
  }

  const snapshot = () => Object.fromEntries([...entries.entries()].map(([name, entry]) => [name, { ...entry.record }]))
  const state_doc = () => serialize_services({ session, manager: options.manager ?? 'session', records: snapshot(), now: clock.now() })

  const commit = () => {
    const doc = state_doc()
    write_chain = write_chain.then(() => write_state(doc)).catch(the_error)
    return write_chain
  }

  const flush = () => write_chain.then(the_null)
  const now_seconds = () => Math.floor(clock.now() / 1000)

  const set_record = (entry, patch) => {
    const previous = { ...entry.record }
    Object.assign(entry.record, patch)
    const next = { ...entry.record }
    if (typeof on_state === 'function') on_state(next, entry.name)
    for (const event of transitions_of(previous, next)) events.emit(event)
    commit()
  }

  const failed_health = (entry) => (entry.definition?.health === null || entry.definition?.health === undefined ? null : false)

  const healthy_for = async (entry) => {
    if (entry.definition?.health === null || entry.definition?.health === undefined) return null
    const record = { ...entry.record }
    return Promise.resolve()
      .then(() => probe_definition_health(entry.definition, {
        roots, record, checks: health_checks, connect: health_connect,
      }))
      .catch(the_error)
      .then((value) => (value instanceof Error ? null : value))
  }

  const write_failure = (entry, status) => {
    if (coordinator_log === null) return null
    return write_line(coordinator_log, 'error', 'dominux', `${entry.name} exited (${describe_status(status)})`)
  }

  const clear_timer = (entry, field) => {
    if (entry[field] === null) return
    clock.clearTimeout(entry[field])
    entry[field] = null
  }

  const clear_timers = (entry) => {
    clear_timer(entry, 'restart_timer')
    clear_timer(entry, 'watchdog_timer')
    if (entry.cancel_ready !== null) {
      const cancel = entry.cancel_ready
      entry.cancel_ready = null
      cancel({ status: 'stopped' })
    }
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

  const arm_watchdog = (entry) => {
    const seconds = Number(entry.definition.watchdogSec ?? 0)
    if (!(seconds > 0)) return null
    clear_timer(entry, 'watchdog_timer')
    entry.watchdog_timer = clock.setTimeout(() => {
      entry.watchdog_timer = null
      fail_runtime(entry, 'watchdog-timeout')
    }, Math.round(seconds * 2 * 1000))
    return null
  }

  const terminate_child = (entry) => {
    const child = entry.child
    if (child === null) return Promise.resolve(entry.exit_status)
    const options = {
      clock, status: entry.status ?? settle_status(child), kill: send_kill,
      signal: entry.definition.killSignal ?? 'SIGTERM', timeoutMs: Math.round(entry.definition.stopTimeoutSec * 1000),
      killTimeoutMs: KILL_SETTLE_MS,
    }
    return stop_child(child, options)
  }

  const is_stopping_entry = (entry) => stopping || entry.stopping

  const activate = async (entry) => {
    entry.active_since = clock.now()
    const active_patch = { active: 'active', sub: 'running', ready: true, readyAt: now_seconds(), lastError: null, exitCode: null, exitSignal: null, crashLoop: false }
    set_record(entry, active_patch)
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
    const patch = {
      active: 'failed', sub: 'failed', ready: false, lastError: reason, pid: null, mainPid: null,
      exitCode: status?.code ?? null, exitSignal: status?.signal ?? null, crashLoop: false, healthy: failed_health(entry),
    }
    set_record(entry, patch)
    await commit()
  }

  const reset_stable_history = (entry) => {
    const stable_ms = Math.round(Number(entry.definition.stableSec ?? 60) * 1000)
    if (entry.active_since !== null && clock.now() - entry.active_since >= stable_ms) entry.start_history = []
  }

  const start_limit_hit = (entry) => {
    const window_ms = Math.round(Number(entry.definition.startLimit?.intervalSec ?? 10) * 1000)
    const cutoff = clock.now() - window_ms
    entry.start_history = entry.start_history.filter((stamp) => stamp > cutoff)
    return entry.start_history.length >= Number(entry.definition.startLimit?.count ?? 5)
  }

  const handle_exit = async (entry, child, status) => {
    if (is_stopping_entry(entry) || entry.child !== child) return
    clear_timers(entry)
    if (entry.cancel_ready !== null) entry.cancel_ready({ status: 'exited' })
    entry.child = null
    entry.exit_status = status
    reset_stable_history(entry)
    entry.active_since = null
    const failed_healthy = failed_health(entry)
    const exit_patch = { pid: null, mainPid: null, ready: false, exitCode: status?.code ?? null, exitSignal: status?.signal ?? null, crashLoop: false }
    if (fatal_of(entry.definition)) {
      const failed = !status.success
      set_record(entry, { ...exit_patch, active: failed ? 'failed' : 'inactive', sub: failed ? 'failed' : 'dead', lastError: failed ? (status.signal ? 'signal' : 'exit-code') : null, healthy: failed ? failed_healthy : null })
      await release_service_links(entry, options)
      await commit()
      resolve_end_once({ stopped: false, reason: 'fatal', unit: entry.name, status })
      return
    }
    if (should_restart(entry.definition, status)) {
      clear_timer(entry, 'watchdog_timer')
      if (start_limit_hit(entry)) {
        set_record(entry, { ...exit_patch, active: 'failed', sub: 'failed', lastError: 'start-limit-hit', crashLoop: true, healthy: failed_healthy })
        await release_service_links(entry, options)
        await write_failure(entry, status)
        await commit()
        return
      }
      const attempt = entry.record.restarts + 1
      set_record(entry, { ...exit_patch, active: 'activating', sub: 'auto-restart', lastError: status?.signal ? 'signal' : 'exit-code', healthy: failed_healthy })
      await write_failure(entry, status)
      await commit()
      entry.restart_timer = clock.setTimeout(() => {
        entry.restart_timer = null
        restart_spawn(entry)
      }, backoff_delay(entry.definition, attempt))
      return
    }
    set_record(entry, { ...exit_patch, active: failed_state(status), sub: status?.success === true ? 'dead' : 'failed', lastError: status?.success === true ? null : (status?.signal ? 'signal' : 'exit-code'), healthy: status?.success === true ? null : failed_healthy })
    await release_service_links(entry, options)
    await write_failure(entry, status)
    await commit()
  }

  const failed_state = (status) => (status?.success === true ? 'inactive' : 'failed')

  const track_child = (entry, child) => {
    const status = settle_status(child)
    entry.status = status
    status.then((result) => handle_exit(entry, child, result), () => handle_exit(entry, child, { code: null, signal: null, success: false }))
  }

  const prepare_dirs = async (entry) => {
    await ensure(roots.runtime)
    await ensure(roots.log)
    await ensure(roots.state)
    await ensure(service_state_dir(entry.definition, roots))
    await ensure(service_runtime_dir(entry.definition, roots))
  }

  const spawn_unit = async (entry) => {
    if (entry.definition.scope !== 'system' || !Array.isArray(entry.unit.argv)) return { ok: true, unit: entry.unit }
    const checked = await prepare_system_spawn(entry.definition, entry.unit.argv, privilege_options)
    if (checked.ok !== true) {
      const error = new Error(checked.message)
      error.serviceCode = checked.code
      error.hint = checked.hint
      return error
    }
    return { ok: true, unit: { ...entry.unit, argv: checked.argv } }
  }

  const prepare_cgroup = async (entry) => {
    if (cgroup_factory === null || entry.manager !== 'session') return null
    const adapter = await Promise.resolve()
      .then(() => cgroup_factory(entry.definition, { ...cgroup_options, name: entry.name }))
      .catch(the_error)
    if (adapter === null || adapter === undefined || adapter instanceof Error) return null
    if (typeof adapter.ensure === 'function') await Promise.resolve().then(() => adapter.ensure()).catch(the_error)
    if (typeof adapter.apply_limits === 'function') {
      await Promise.resolve().then(() => adapter.apply_limits(entry.definition.cgroup)).catch(the_error)
    }
    entry.cgroup = adapter
    return adapter
  }

  const sweep_adapter = (adapter) => {
    if (adapter === null || adapter === undefined) return Promise.resolve(null)
    const work = []
    if (typeof adapter.sweep === 'function') work.push(Promise.resolve().then(() => adapter.sweep('SIGKILL')).catch(the_error))
    if (typeof adapter.remove === 'function') work.push(Promise.resolve().then(() => adapter.remove()).catch(the_error))
    return Promise.all(work).then(the_null)
  }

  const release_cgroup = async (entry) => {
    const cgroup = entry.cgroup
    const pending = entry.cgroup_loading
    entry.cgroup = null
    entry.cgroup_loading = null
    if (sweep !== true) return
    if (cgroup !== null && cgroup !== undefined) {
      await sweep_adapter(cgroup)
      return
    }
    if (pending !== null && pending !== undefined) {
      Promise.resolve(pending).then(sweep_adapter).catch(the_error)
    }
  }

  const begin_cgroup = (entry) => {
    if (entry.cgroup_loading !== null || cgroup_factory === null || entry.manager !== 'session') return
    entry.cgroup_loading = prepare_cgroup(entry).then((adapter) => {
      entry.cgroup_loading = null
      return adapter
    }, (error) => {
      entry.cgroup_loading = null
      return error
    })
  }

  const spawn_child = async (entry) => {
    const env_info = await Promise.resolve().then(() => resolve_env(entry.unit)).catch(the_error)
    if (env_info instanceof Error) return env_info
    const log_name = service_log_file(entry.definition, roots)
    if (rotate_log !== null) await rotate_log(log_name).catch(the_error)
    const act_env = activation_environment(entry.listeners)
    const fds = listener_fds(entry.listeners)
    const context = {
      name: entry.name,
      env: { ...(env_info.env ?? {}), ...act_env },
      unset: env_info.unset ?? [],
      cwd: service_state_dir(entry.definition, roots),
      log_file: log_name,
    }
    if (fds.length > 0) context.fds = fds
    const prepared = await spawn_unit(entry)
    if (prepared instanceof Error) return prepared
    return Promise.resolve().then(() => spawn(prepared.unit, context)).catch(the_error)
  }

  const fail_start = async (entry, reason, status = null) => {
    const patch = {
      active: 'failed', sub: 'failed', ready: false, lastError: reason, pid: null, mainPid: null,
      exitCode: status?.code ?? null, exitSignal: status?.signal ?? null, crashLoop: false, healthy: failed_health(entry),
    }
    set_record(entry, patch)
    await commit()
    if (fatal_of(entry.definition)) {
      resolve_end_once({ stopped: false, reason: 'fatal', unit: entry.name, status: status ?? { code: null, signal: null, success: false } })
    }
  }

  const prepare_links = async (entry) => {
    if (entry.manager !== 'session') return { ok: true, skipped: true }
    if (!entry.external && entry.listeners.length === 0) {
      const prepared = await prepare_service_listeners(entry, roots, options)
      if (prepared.ok !== true) return prepared
      if (prepared.external) {
        entry.external = true
        entry.manager = 'host'
        return { ok: true, external: true }
      }
      entry.listeners = prepared.listeners
    }
    const notify = await prepare_service_notify(entry, roots, options)
    if (notify.ok !== true) return notify
    if (notify.socket !== null) entry.notify_socket = notify.socket
    return { ok: true }
  }

  const start_unit = async (entry, start_options = {}) => {
    if (stopping) return false
    if (entry.manager !== 'session') return true
    if (entry.activating) return false
    if (requires_failed(entry)) {
      set_record(entry, { active: 'failed', sub: 'failed', lastError: 'dependency-failed', ready: false, crashLoop: false, healthy: failed_health(entry) })
      await commit()
      return false
    }
    entry.activating = true
    try {
      entry.stopping = false
      entry.notify_ready = false
      entry.exit_status = null
      await prepare_dirs(entry)
      begin_cgroup(entry)
      const links = await prepare_links(entry)
      if (links.ok !== true) {
        await fail_start(entry, links.code ?? 'socket-error')
        await release_service_links(entry, options)
        return false
      }
      if (links.external === true) {
        set_record(entry, { manager: 'host', active: 'active', sub: 'running', ready: true, readyAt: now_seconds(), lastError: null, crashLoop: false, healthy: null })
        await commit()
        return true
      }
      if (entry.on_demand && start_options.force !== true && entry.record.active !== 'active' && entry.child === null) {
        set_record(entry, { active: 'inactive', sub: 'waiting', ready: false, pid: null, mainPid: null, crashLoop: false, healthy: null })
        ensure_poll_loop(entry)
        await commit()
        return true
      }
      const start_patch = {
        active: 'activating', sub: 'start', ready: false, pid: null, mainPid: null, since: now_seconds(), readyAt: null,
        lastError: null, exitCode: null, exitSignal: null, status: null, crashLoop: false, healthy: null,
      }
      set_record(entry, start_patch)
      await commit()
      ensure_poll_loop(entry)
      const child = prestarted[entry.name] ?? await spawn_child(entry)
      if (child === null || child === undefined || child instanceof Error) {
        await fail_start(entry, child?.serviceCode ?? 'spawn-failed')
        await release_service_links(entry, options)
        await release_cgroup(entry)
        return false
      }
      entry.child = child
      const cgroup_pending = entry.cgroup_loading
      if (cgroup_pending !== null && child.pid !== undefined) {
        Promise.resolve(cgroup_pending).then((adapter) => {
          if (adapter === null || adapter === undefined || typeof adapter.add_pid !== 'function') return null
          return adapter.add_pid(child.pid)
        }).catch(the_error)
      } else if (entry.cgroup !== null && typeof entry.cgroup.add_pid === 'function' && child.pid !== undefined) {
        Promise.resolve().then(() => entry.cgroup.add_pid(child.pid)).catch(the_error)
      }
      entry.record.pid = child.pid ?? null
      entry.record.mainPid = child.pid ?? null
      entry.start_history.push(clock.now())
      track_child(entry, child)
      if (prestarted[entry.name] !== undefined) {
        await activate(entry)
        return true
      }
      const ready = await wait_until_ready(entry, ready_context)
      if (stopping || entry.stopping) return false
      if (ready.status === 'ready') {
        if (entry.child !== child) return false
        await activate(entry)
        return true
      }
      if (ready.status === 'timeout') {
        entry.stopping = true
        clear_timers(entry)
        const status = await terminate_child(entry)
        entry.child = null
        entry.exit_status = status
        await release_cgroup(entry)
        await fail_start(entry, 'readiness-timeout', status)
        await release_service_links(entry, options)
        return false
      }
      return false
    } finally {
      entry.activating = false
    }
  }

  const restart_spawn = async (entry) => {
    if (stopping || entry.stopping || entry.record.active === 'failed') return
    entry.record.restarts = (entry.record.restarts ?? 0) + 1
    await start_unit(entry, { reuse: true, force: true })
  }

  const stop_entry = async (entry, stop_options = {}) => {
    entry.stopping = true
    clear_timers(entry)
    if (entry.manager !== 'session') return
    if (entry.child === null) {
      await release_service_links(entry, options)
      await release_cgroup(entry)
      if (entry.record.active === 'failed' && stop_options.reset_failed !== true) return
      if (entry.record.active !== 'inactive' || entry.record.sub !== 'dead') {
        set_record(entry, { active: 'inactive', sub: 'dead', ready: false, pid: null, mainPid: null, crashLoop: false, healthy: null })
        await commit()
      }
      return
    }
    set_record(entry, { active: 'deactivating', sub: 'stop', ready: false, healthy: null })
    await commit()
    const status = await terminate_child(entry)
    entry.child = null
    entry.exit_status = status
    entry.active_since = null
    await release_service_links(entry, options)
    await release_cgroup(entry)
    const stop_patch = { active: 'inactive', sub: 'dead', ready: false, pid: null, mainPid: null, exitCode: status?.code ?? null, exitSignal: status?.signal ?? null, lastError: null, crashLoop: false, healthy: null }
    set_record(entry, stop_patch)
    await commit()
  }

  const stop_all = async () => {
    for (const name of [...order].reverse()) {
      const entry = entries.get(name)
      if (entry !== undefined) await stop_entry(entry)
    }
    await stop_manager()
    await stop_control()
    if (dbus_probe !== null) await Promise.resolve().then(() => dbus_probe.close()).catch(the_error)
    stop_poll_loop()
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

  const poll_once = async () => {
    if (stopping) return null
    if (service_manager !== null) await Promise.resolve().then(() => service_manager.pump()).catch(the_error)
    for (const entry of entries.values()) {
      const messages = await drain_entry_notify(entry, options)
      for (const text of messages) apply_notify(entry, text)
    }
    for (const entry of entries.values()) {
      if (!entry.on_demand || entry.child !== null || entry.activating || entry.stopping) continue
      if (entry.record.active === 'active') continue
      if (await entry_triggered(entry, options)) start_unit(entry, { force: true }).catch(the_error)
    }
    return null
  }

  const stop_poll_loop = () => {
    if (poll_timer !== null) {
      clock.clearTimeout(poll_timer)
      poll_timer = null
    }
  }

  const needs_poll = () =>
    service_manager !== null ||
    [...entries.values()].some((item) => item.notify_socket !== null || (item.on_demand && item.listeners.length > 0))

  const ensure_poll_loop = (entry) => {
    if (stopping || poll_timer !== null) return
    if (!needs_poll()) return
    const tick = async () => {
      poll_timer = null
      await poll_once()
      if (!stopping) schedule_poll()
    }
    poll_timer = clock.setTimeout(tick, poll_interval)
  }

  const schedule_poll = () => {
    if (stopping || poll_timer !== null) return
    if (!needs_poll()) return
    poll_timer = clock.setTimeout(async () => {
      poll_timer = null
      await poll_once()
      schedule_poll()
    }, poll_interval)
  }

  const control_api = create_supervisor_control({
    entries,
    snapshot,
    start_unit,
    stop_entry,
    roots,
    options,
  })

  const ensure_control = async () => {
    if (options.control === false || control_attempted) return control_server
    control_attempted = true
    const path = options.control_path ?? `${roots.runtime}/service.sock`
    const server = await create_control_server({
      ...(options.control_options ?? {}),
      path,
      scope: options.scope ?? roots.scope ?? 'session',
      allowed_uid: options.allowed_uid,
      control: control_api,
    })
    if (server instanceof Error) {
      control_error = server
      return null
    }
    const started = await server.start()
    if (started instanceof Error) {
      control_error = started
      return null
    }
    control_server = server
    return control_server
  }

  const stop_control = async () => {
    if (control_server === null) return null
    const server = control_server
    control_server = null
    await server.stop().catch(the_error)
    return null
  }

  const ensure_manager = async () => {
    if (manager_options === null || service_manager !== null || manager_error !== null || stopping) return service_manager
    const attached = await attach_service_manager({
      ...manager_options,
      control: control_api,
      events,
      close_bus: manager_options.close_bus ?? true,
    })
    if (attached instanceof Error) {
      manager_error = attached
      return null
    }
    service_manager = attached
    schedule_poll()
    return service_manager
  }

  const stop_manager = async () => {
    if (service_manager === null) return null
    const manager = service_manager
    service_manager = null
    await Promise.resolve().then(() => manager.close()).catch(the_error)
    return null
  }

  const start = async () => {
    if (options.control !== false) await ensure_control()
    const early = manager_options !== null && (manager_options.bus !== undefined && manager_options.bus !== null)
    if (early) await ensure_manager()
    const failed = []
    for (const name of order) {
      if (stopping || end_result !== null) break
      const entry = entries.get(name)
      if (entry === undefined) continue
      const ok = await start_unit(entry)
      if (!ok) failed.push(name)
    }
    await commit()
    if (manager_options !== null && service_manager === null && manager_error === null) await ensure_manager()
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
    control_server: () => control_server,
    control_error: () => control_error,
    events,
    subscribe: (listener) => events.subscribe(listener),
    manager: () => service_manager,
    manager_error: () => manager_error,
    poll: poll_once,
    records: snapshot,
    entries: () => new Map(entries),
  }
  return api
}
