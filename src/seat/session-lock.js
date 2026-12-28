import { readDir, readFile, remove, writeFile } from 'rt:io'
import { is_seat_id } from './model.js'
const SESSION_LOCK_PREFIX = 'session-', SESSION_LOCK_SUFFIX = '.lock', LOCK_FILE = /^session-(\d+)\.lock$/, the_error = (error) => error, as_empty = () => []
const is_object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const positive_pid = (value) => Number.isInteger(value) && value > 0, nonempty = (value) => value === null || (typeof value === 'string' && value !== '')
export const session_lock_path = (state_dir, display) => `${state_dir}/${SESSION_LOCK_PREFIX}${display}${SESSION_LOCK_SUFFIX}`
export const display_of_lock = (name) => {
  const value = typeof name === 'string' ? name : name?.name ?? '', match = LOCK_FILE.exec(value.slice(value.lastIndexOf('/') + 1))
  return match === null ? null : Number(match[1])
}
export const is_session_lock_file = (name) => display_of_lock(name) !== null
export const normalize_session_lock = (raw = {}) => {
  const source = is_object(raw) ? raw : {}
  return { pid: source.pid ?? null, display: source.display ?? null, session: source.session ?? null,
    seat: source.seat ?? null, version: source.version ?? null,
    pids: Array.isArray(source.pids) ? source.pids.filter(positive_pid) : [], startedAt: source.startedAt ?? null,}
}
const lock_errors = (lock) => {
  const errors = []
  if (!positive_pid(lock.pid)) errors.push('pid must be a positive integer')
  if (!(Number.isInteger(lock.display) && lock.display >= 0)) errors.push('display must be a non-negative integer')
  if (typeof lock.session !== 'string' || lock.session === '') errors.push('session must be a non-empty string')
  if (lock.seat !== null && !is_seat_id(lock.seat)) errors.push('seat must be a seat id')
  if (!nonempty(lock.version)) errors.push('version must be null or a non-empty string')
  if (!nonempty(lock.startedAt)) errors.push('startedAt must be null or a non-empty string')
  return errors
}
export const validate_session_lock = (raw = {}) => {
  if (!is_object(raw)) return { ok: false, errors: ['session lock must be an object'] }
  const lock = normalize_session_lock(raw), errors = lock_errors(lock)
  return errors.length > 0 ? { ok: false, errors } : { ok: true, lock }
}
export const serialize_session_lock = (raw = {}) => {
  const checked = validate_session_lock(raw)
  return checked.ok ? { ok: true, text: `${JSON.stringify(checked.lock)}\n` } : checked
}
const parse_json = (text) => {
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch (error) {
    return { ok: false, errors: [`invalid session lock JSON: ${error.message}`] }
  }
}
export const parse_session_lock = (text) => {
  if (typeof text !== 'string') return { ok: false, errors: ['session lock text must be a string'] }
  const parsed = parse_json(text)
  return parsed.ok ? validate_session_lock(parsed.value) : parsed
}
export const read_session_lock = async (path, io = {}) => {
  const read = io.read ?? readFile, text = await Promise.resolve().then(() => read(path, { encoding: 'utf8' })).catch(the_error)
  if (text instanceof Error) return { ok: false, errors: [`cannot read ${path}: ${text.message}`] }
  return parse_session_lock(text)
}
export const write_session_lock = async (path, record, io = {}) => {
  const checked = validate_session_lock(record)
  if (!checked.ok) return checked
  const write = io.write ?? writeFile
  const written = await Promise.resolve().then(() => write(path, `${JSON.stringify(checked.lock)}\n`)).catch(the_error)
  if (written instanceof Error) return { ok: false, errors: [`cannot write ${path}: ${written.message}`] }
  return { ok: true, path, lock: checked.lock }
}
export const clear_session_lock = async (path, io = {}) => {
  await Promise.resolve().then(() => (io.remove ?? remove)(path)).catch(the_error)
  return { ok: true, path }
}
export const list_session_locks = async (state_dir, io = {}) => {
  const entries = await Promise.resolve().then(() => (io.readDir ?? readDir)(state_dir)).catch(as_empty)
  return (Array.isArray(entries) ? entries : []).map((entry) => {
    const name = typeof entry === 'string' ? entry : entry?.name, display = display_of_lock(name)
    return display === null ? null : { name, display, path: `${state_dir}/${name}` }
  }).filter((entry) => entry !== null).sort((left, right) => left.display - right.display)
}
