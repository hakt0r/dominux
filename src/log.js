import { appendFile } from 'rt:io'
import { the_error } from './async.js'
const LEVELS = Object.freeze({ debug: 10, info: 20, warn: 30, error: 40, silent: 100 })
const render = (level, scope, message, extra) =>
  `${new Date().toISOString()} ${level.toUpperCase()} ${scope}: ${message}${
    extra === undefined ? '' : ` ${JSON.stringify(extra)}`
  }`
export const file_sink = (path, write = appendFile) => {
  let pending = Promise.resolve()
  return (line) => {
    pending = pending.then(() => write(path, `${line}\n`)).catch(the_error)
    return null
  }
}
export const create_log = (level = 'info', sink = (line) => console.error(line)) => {
  const threshold = LEVELS[level] ?? LEVELS.info
  const emit = (name, scope, message, extra) => {
    if (LEVELS[name] < threshold) return
    sink(render(name, scope, message, extra))
  }
  return {
    debug: (scope, message, extra) => emit('debug', scope, message, extra),
    info: (scope, message, extra) => emit('info', scope, message, extra),
    warn: (scope, message, extra) => emit('warn', scope, message, extra),
    error: (scope, message, extra) => emit('error', scope, message, extra),
    level,
  }
}
export const open_log = (level = 'info', path = null) =>
  create_log(level, path === null || path === undefined || path === '' ? undefined : file_sink(path))
export const log = create_log('info')
