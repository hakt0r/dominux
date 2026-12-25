// log — one line per record, level filtered, never throws.

import { appendFile } from 'rt:io'

const LEVELS = Object.freeze({ debug: 10, info: 20, warn: 30, error: 40, silent: 100 })

const the_error = (error) => error
const timestamp = () => new Date().toISOString()

const render = (level, scope, message, extra) => {
  const tail = extra === undefined ? '' : ` ${JSON.stringify(extra)}`
  return `${timestamp()} ${level.toUpperCase()} ${scope}: ${message}${tail}`
}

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

const SHARED = create_log('info')

export const log = SHARED
