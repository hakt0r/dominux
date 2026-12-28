import { appendFile, readFile, stat, rename, writeFile, env } from 'rt:io'
export const LOG_LIMIT = 1024 * 1024
const PUMP_RETRY_MS = 250, the_error = (error) => error, the_null = () => null, as_ended = () => true, as_interrupted = () => false
export const log_file = (root, name) => `${root}/${name}.log`
const json_logging = (options = {}) => options.json ?? env('DOMINUX_LOG_JSON') === '1'
export const format_line = (level, service, message, extra, options = {}) => {
  const ts = new Date(options.now ?? Date.now()).toISOString()
  if (json_logging(options)) {
    return JSON.stringify({ ts, level: String(level).toLowerCase(), service, msg: String(message), fields: extra ?? {} })
  }
  return `${ts} ${String(level).toUpperCase()} ${service}: ${message}${extra === undefined ? '' : ` ${JSON.stringify(extra)}`}`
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
const pump_until_eof = async (stream, path) => {
  const drain = async () => {
    for await (const line of stream.lines()) await appendFile(path, `${line}\n`)
    return true
  }
  if (await drain().then(as_ended, as_interrupted)) return null
  await new Promise((resolve) => setTimeout(resolve, PUMP_RETRY_MS))
  return pump_until_eof(stream, path)
}
export const pump = (stream, path) =>
  stream === null || stream === undefined ? Promise.resolve(null) : pump_until_eof(stream, path)
