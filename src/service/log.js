import { appendFile, env, readFile, rename, stat, writeFile } from 'rt:io'
import { as_false, as_true, the_error, the_null } from '../async.js'
export const LOG_LIMIT = 1024 * 1024
export const log_file = (root, name) => `${root}/${name}.log`
const json_logging = (options = {}) => options.json ?? env('DOMINUX_LOG_JSON') === '1'
export const format_line = (level, service, message, extra, options = {}) => {
  const ts = new Date(options.now ?? Date.now()).toISOString()
  if (json_logging(options)) {
    return JSON.stringify({
      ts,
      level: String(level).toLowerCase(),
      service,
      msg: String(message),
      fields: extra ?? {},
    })
  }
  return `${ts} ${String(level).toUpperCase()} ${service}: ${message}${
    extra === undefined ? '' : ` ${JSON.stringify(extra)}`
  }`
}
export const write_line = (path, level, service, message, extra, options = {}) =>
  appendFile(path, `${format_line(level, service, message, extra, options)}\n`).catch(the_error)
export const rotate_if_large = async (path, limit = LOG_LIMIT) => {
  const info = await stat(path).catch(the_null)
  if (info === null || Number(info.size) <= limit) return null
  const archived = await rename(path, `${path}.1`).then(() => true, the_error)
  if (archived instanceof Error) return archived
  return writeFile(path, '').then(() => null, the_error)
}
export const tail = async (path, count = 20) => {
  const text = await readFile(path, { encoding: 'utf8' }).catch(the_null)
  return text === null ? null : text.trimEnd().split('\n').slice(-count).join('\n')
}
const is_timeout = (error) =>
  error?.name === 'TimeoutError' || error?.name === 'TimedOut' || error?.code === 'ETIMEDOUT' ||
  /timed\s*out/i.test(typeof error?.message === 'string' ? error.message : '')
const drain_lines = async (stream, path) => {
  for await (const line of stream.lines()) await appendFile(path, `${line}\n`)
  return true
}
const pump_until_eof = async (stream, path) => {
  for (;;) {
    const drained = await drain_lines(stream, path).then(as_true, the_error)
    if (drained === true) return null
    if (!is_timeout(drained)) return drained
  }
}
export const pump = (stream, path) =>
  stream === null || stream === undefined ? Promise.resolve(null) : pump_until_eof(stream, path)
