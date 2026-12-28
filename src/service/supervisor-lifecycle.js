import { the_error } from '../async.js'
import { settle_status } from './process.js'
import { service_log_file, service_runtime_dir, service_state_dir } from './settings.js'
import { fatal_of } from './supervisor-support.js'
import { activation_environment, listener_fds } from './activation.js'
import { prepare_service_listeners, prepare_service_notify } from './supervisor-sockets.js'
import { prepare_system_spawn } from './privileges.js'
import { wait_until_ready } from './readiness.js'
import {
  deactivating_patch_of,
  dependency_failed_patch_of,
  external_patch_of,
  failed_patch_of,
  inactive_patch_of,
  start_patch_of,
  stopped_patch_of,
  waiting_patch_of,
} from './supervisor-patches.js'
export const create_lifecycle = ({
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
  is_stopping,
  requires_failed,
  begin_cgroup,
  release_cgroup,
  track_cgroup_pid,
  clear_timers,
  terminate_child,
  release_links,
  resolve_end_once,
  activate,
  ensure_poll,
  on_child_exit,
}) => {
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
  const spawn_child = async (entry) => {
    const env_info = await Promise.resolve().then(() => resolve_env(entry.unit)).catch(the_error)
    if (env_info instanceof Error) return env_info
    const log_name = service_log_file(entry.definition, roots)
    if (rotate_log !== null) await rotate_log(log_name).catch(the_error)
    const act_env = activation_environment(entry.listeners), fds = listener_fds(entry.listeners)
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
    set_record(entry, failed_patch_of(reason, status, failed_health(entry)))
    await commit()
    if (fatal_of(entry.definition)) {
      resolve_end_once({
        stopped: false,
        reason: 'fatal',
        unit: entry.name,
        status: status ?? { code: null, signal: null, success: false },
      })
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
  const track_child = (entry, child) => {
    const status = settle_status(child)
    entry.status = status
    status.then(
      (result) => on_child_exit(entry, child, result),
      () => on_child_exit(entry, child, { code: null, signal: null, success: false }),
    )
  }
  const fail_dependency = async (entry) => {
    set_record(entry, dependency_failed_patch_of(failed_health(entry)))
    await commit()
    return false
  }
  const fail_links = async (entry, links) => {
    await fail_start(entry, links.code ?? 'socket-error')
    await release_links(entry)
    return false
  }
  const fail_spawn = async (entry, child) => {
    await fail_start(entry, child?.serviceCode ?? 'spawn-failed')
    await release_links(entry)
    await release_cgroup(entry)
    return false
  }
  const mark_external = async (entry) => {
    set_record(entry, external_patch_of(now_seconds()))
    await commit()
    return true
  }
  const mark_waiting = async (entry) => {
    set_record(entry, waiting_patch_of())
    ensure_poll(entry)
    await commit()
    return true
  }
  const start_child = async (entry) => {
    const child = prestarted[entry.name] ?? await spawn_child(entry)
    if (child === null || child === undefined || child instanceof Error) return child
    entry.child = child
    track_cgroup_pid(entry, child)
    entry.record.pid = child.pid ?? null
    entry.record.mainPid = child.pid ?? null
    entry.start_history.push(clock.now())
    track_child(entry, child)
    return child
  }
  const handle_ready = async (entry, child, ready) => {
    if (is_stopping() || entry.stopping) return false
    if (ready.status === 'ready') {
      if (entry.child !== child) return false
      await activate(entry)
      return true
    }
    if (ready.status !== 'timeout') return false
    entry.stopping = true
    clear_timers(entry)
    const status = await terminate_child(entry)
    entry.child = null
    entry.exit_status = status
    await release_cgroup(entry)
    await fail_start(entry, 'readiness-timeout', status)
    await release_links(entry)
    return false
  }
  const start_unit = async (entry, start_options = {}) => {
    if (is_stopping()) return false
    if (entry.manager !== 'session') return true
    if (entry.activating) return false
    if (requires_failed(entry)) return fail_dependency(entry)
    entry.activating = true
    try {
      entry.stopping = false
      entry.notify_ready = false
      entry.exit_status = null
      await prepare_dirs(entry)
      begin_cgroup(entry)
      const links = await prepare_links(entry)
      if (links.ok !== true) return fail_links(entry, links)
      if (links.external === true) return mark_external(entry)
      if (entry.on_demand && start_options.force !== true && entry.record.active !== 'active' && entry.child === null) {
        return mark_waiting(entry)
      }
      set_record(entry, start_patch_of(now_seconds()))
      await commit()
      ensure_poll(entry)
      const child = await start_child(entry)
      if (child === null || child === undefined || child instanceof Error) return fail_spawn(entry, child)
      if (prestarted[entry.name] !== undefined) {
        await activate(entry)
        return true
      }
      const ready = await wait_until_ready(entry, ready_context)
      return handle_ready(entry, child, ready)
    } finally {
      entry.activating = false
    }
  }
  const restart_spawn = async (entry) => {
    if (is_stopping() || entry.stopping || entry.record.active === 'failed') return
    entry.record.restarts = (entry.record.restarts ?? 0) + 1
    await start_unit(entry, { reuse: true, force: true })
  }
  const stop_entry = async (entry, stop_options = {}) => {
    entry.stopping = true
    clear_timers(entry)
    if (entry.manager !== 'session') return
    if (entry.child === null) {
      await release_links(entry)
      await release_cgroup(entry)
      if (entry.record.active === 'failed' && stop_options.reset_failed !== true) return
      if (entry.record.active !== 'inactive' || entry.record.sub !== 'dead') {
        set_record(entry, inactive_patch_of())
        await commit()
      }
      return
    }
    set_record(entry, deactivating_patch_of())
    await commit()
    const status = await terminate_child(entry)
    entry.child = null
    entry.exit_status = status
    entry.active_since = null
    await release_links(entry)
    await release_cgroup(entry)
    set_record(entry, stopped_patch_of(status))
    await commit()
  }
  return { start_unit, restart_spawn, stop_entry }
}
