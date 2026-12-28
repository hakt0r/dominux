import { service_log_file } from './settings.js'
import { tail } from './log.js'
const unit_error = (code, message) => Object.assign(new Error(message), { code })
const start_failure = (entry) => {
  const reason = entry.record.lastError ?? 'failed'
  return unit_error(
    reason === 'readiness-timeout' ? 'timeout' : 'failed',
    `service ${entry.name} failed to start (${reason})`,
  )
}
export const create_supervisor_control = ({ entries, snapshot, start_unit, stop_entry, roots, options = {} }) => {
  const require_entry = (name) => {
    const entry = entries.get(name)
    return entry === undefined ? unit_error('unknown-unit', `unknown service unit ${name}`) : entry
  }
  const require_managable = (
    entry,
  ) => (entry.manager === 'session'
    ? entry
    : unit_error('not-managable', `service ${entry.name} is managed by ${entry.manager}`))
  const with_entry = (name) => {
    const entry = require_entry(name)
    return entry instanceof Error ? entry : require_managable(entry)
  }
  const start = async (name) => {
    const entry = with_entry(name)
    if (entry instanceof Error) return entry
    if (entry.record.active === 'active' && entry.child !== null) return { ...entry.record }
    const ok = await start_unit(entry, { force: true })
    return ok ? { ...entry.record } : start_failure(entry)
  }
  const stop = async (name) => {
    const entry = with_entry(name)
    if (entry instanceof Error) return entry
    await stop_entry(entry, { reset_failed: true })
    return { ...entry.record }
  }
  const restart = async (name) => {
    const entry = with_entry(name)
    if (entry instanceof Error) return entry
    await stop_entry(entry, { reset_failed: true })
    const ok = await start_unit(entry, { force: true })
    return ok ? { ...entry.record } : start_failure(entry)
  }
  return {
    list: async () => Object.values(snapshot()),
    status: async (name) => {
      const entry = require_entry(name)
      return entry instanceof Error ? entry : { ...entry.record }
    },
    start,
    stop,
    restart,
    reload: async () => {
      if (typeof options.reload === 'function') await options.reload()
      return {}
    },
    log: async (name, log_options = {}) => {
      const entry = require_entry(name)
      if (entry instanceof Error) return entry
      const path = service_log_file(entry.definition, roots), text = await tail(path, log_options?.lines ?? 20)
      return { name, path, lines: text === null ? [] : text.split('\n'), text: text ?? '' }
    },
  }
}
