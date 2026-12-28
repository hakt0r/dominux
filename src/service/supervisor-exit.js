import { backoff_delay, fatal_of, should_restart } from './supervisor-support.js'
import { exit_patch_of } from './supervisor-patches.js'
const failed_state = (status) => (status?.success === true ? 'inactive' : 'failed')
export const create_exit_handler = ({
  clock,
  is_stopping_entry,
  clear_timers,
  clear_timer,
  release_links,
  set_record,
  commit,
  resolve_end_once,
  start_limit_hit,
  restart_spawn,
  write_failure,
  failed_health,
  reset_stable_history,
}) =>
async (entry, child, status) => {
  if (is_stopping_entry(entry) || entry.child !== child) return
  clear_timers(entry)
  if (entry.cancel_ready !== null) entry.cancel_ready({ status: 'exited' })
  entry.child = null
  entry.exit_status = status
  reset_stable_history(entry)
  entry.active_since = null
  const failed_healthy = failed_health(entry)
  const exit_patch = exit_patch_of(status)
  if (fatal_of(entry.definition)) {
    const failed = !status.success
    set_record(entry, {
      ...exit_patch,
      active: failed ? 'failed' : 'inactive',
      sub: failed ? 'failed' : 'dead',
      lastError: failed ? (status.signal ? 'signal' : 'exit-code') : null,
      healthy: failed ? failed_healthy : null,
    })
    await release_links(entry)
    await commit()
    resolve_end_once({ stopped: false, reason: 'fatal', unit: entry.name, status })
    return
  }
  if (should_restart(entry.definition, status)) {
    clear_timer(entry, 'watchdog_timer')
    if (start_limit_hit(entry)) {
      set_record(entry, {
        ...exit_patch,
        active: 'failed',
        sub: 'failed',
        lastError: 'start-limit-hit',
        crashLoop: true,
        healthy: failed_healthy,
      })
      await release_links(entry)
      await write_failure(entry, status)
      await commit()
      return
    }
    const attempt = entry.record.restarts + 1
    set_record(entry, {
      ...exit_patch,
      active: 'activating',
      sub: 'auto-restart',
      lastError: status?.signal ? 'signal' : 'exit-code',
      healthy: failed_healthy,
    })
    await write_failure(entry, status)
    await commit()
    entry.restart_timer = clock.setTimeout(() => {
      entry.restart_timer = null
      restart_spawn(entry)
    }, backoff_delay(entry.definition, attempt))
    return
  }
  set_record(entry, {
    ...exit_patch,
    active: failed_state(status),
    sub: status?.success === true ? 'dead' : 'failed',
    lastError: status?.success === true ? null : (status?.signal ? 'signal' : 'exit-code'),
    healthy: status?.success === true ? null : failed_healthy,
  })
  await release_links(entry)
  await write_failure(entry, status)
  await commit()
}
