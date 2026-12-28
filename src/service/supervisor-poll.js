import { the_error } from '../async.js'
import { drain_entry_notify, entry_triggered } from './supervisor-sockets.js'
export const create_poll_runtime = ({
  clock,
  entries,
  options,
  poll_interval,
  is_stopping,
  get_manager,
  apply_notify,
  start_unit,
}) => {
  let poll_timer = null
  const poll_once = async () => {
    if (is_stopping()) return null
    const manager = get_manager()
    if (manager !== null) await Promise.resolve().then(() => manager.pump()).catch(the_error)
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
    get_manager() !== null ||
    [...entries.values()].some((item) => item.notify_socket !== null || (item.on_demand && item.listeners.length > 0))
  const schedule_poll = () => {
    if (is_stopping() || poll_timer !== null) return
    if (!needs_poll()) return
    poll_timer = clock.setTimeout(async () => {
      poll_timer = null
      await poll_once()
      schedule_poll()
    }, poll_interval)
  }
  const ensure_poll_loop = () => {
    if (is_stopping() || poll_timer !== null) return
    if (!needs_poll()) return
    const tick = async () => {
      poll_timer = null
      await poll_once()
      if (!is_stopping()) schedule_poll()
    }
    poll_timer = clock.setTimeout(tick, poll_interval)
  }
  return { poll_once, stop_poll_loop, schedule_poll, ensure_poll_loop }
}
