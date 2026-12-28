export const create_timer_runtime = ({ clock, on_watchdog_timeout }) => {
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
  const arm_watchdog = (entry) => {
    const seconds = Number(entry.definition.watchdogSec ?? 0)
    if (!(seconds > 0)) return null
    clear_timer(entry, 'watchdog_timer')
    entry.watchdog_timer = clock.setTimeout(() => {
      entry.watchdog_timer = null
      on_watchdog_timeout(entry, 'watchdog-timeout')
    }, Math.round(seconds * 2 * 1000))
    return null
  }
  return { clear_timer, clear_timers, arm_watchdog }
}
