import { as_error } from '../../async.js'
import { MAX_TICK_ERRORS } from './constants.js'
export const tick_error_reporter = (log) => {
  const seen = new Set()
  return function report_tick_error(error) {
    const message = as_error(error).message
    if (seen.has(message)) return null
    if (seen.size >= MAX_TICK_ERRORS) seen.delete(seen.values().next().value)
    seen.add(message)
    log.error('server', 'tick failed', { message })
    return null
  }
}
