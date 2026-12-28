import { mkdir, readDir, readFile, remove, rename, writeFile } from 'rt:io'
import { DEFAULT_VT_MODE, VT_MODES, is_seat_id } from './model.js'
export const SEAT_STATES = Object.freeze(['greeter', 'session', 'stopped', 'failed'])
const DEFAULT_STATE_ROOT = '/run/dominux/seats', the_error = (error) => error, as_empty = () => []
const is_object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const is_pid = (value) => value === null || (Number.isInteger(value) && value >= 1)
const is_path = (value) => value === null || (typeof value === 'string' && value !== '')
const is_lease = (value) => {
  if (value === null) return true
  if (!is_object(value)) return false
  if (value.leaseId !== undefined && (!Number.isInteger(value.leaseId) || value.leaseId < 0)) return false
  if (value.fd !== undefined && (!Number.isInteger(value.fd) || value.fd < -1)) return false
  return true
}
export const state_path = (seat, root = DEFAULT_STATE_ROOT) => `${root}/${seat}.json`
export const normalize_state = (raw = {}) => {
  const source = is_object(raw) ? raw : {}, path = (key) => (source[key] === undefined ? null : source[key])
  return { seat: source.seat ?? '', sessionId: source.sessionId ?? '', display: source.display ?? null, vt: source.vt ?? null,
    vtMode: source.vtMode ?? DEFAULT_VT_MODE, state: source.state ?? 'stopped',
    dmPid: path('dmPid'), serverPid: path('serverPid'), serverUid: path('serverUid'),
    cookieRoot: path('cookieRoot'), cookieUser: path('cookieUser'), displayFile: path('displayFile'), log: path('log'),
    lease: source.lease === undefined ? null : source.lease,}
}
const state_errors = (record) => {
  const errors = []
  if (!is_seat_id(record.seat)) errors.push('seat must be a valid seat id')
  if (typeof record.sessionId !== 'string' || record.sessionId === '') errors.push('sessionId must be a non-empty string')
  if (!Number.isInteger(record.display) || record.display < 0) errors.push('display must be a non-negative integer')
  if (record.vt !== null && (!Number.isInteger(record.vt) || record.vt < 1)) errors.push('vt must be null or a positive integer')
  if (!VT_MODES.includes(record.vtMode)) errors.push(`vtMode must be one of ${VT_MODES.join(', ')}`)
  if (!SEAT_STATES.includes(record.state)) errors.push(`state must be one of ${SEAT_STATES.join(', ')}`)
  if (!is_pid(record.dmPid)) errors.push('dmPid must be null or a positive integer')
  if (!is_pid(record.serverPid)) errors.push('serverPid must be null or a positive integer')
  if (record.serverUid !== null && !(Number.isInteger(record.serverUid) && record.serverUid >= 0)) errors.push('serverUid must be null or a non-negative integer')
  for (const key of ['cookieRoot', 'cookieUser', 'displayFile', 'log']) {
    if (!is_path(record[key])) errors.push(`${key} must be null or a non-empty string`)
  }
  if (!is_lease(record.lease)) errors.push('lease must be null or a valid lease record')
  return errors
}
export const validate_state = (raw = {}) => {
  if (!is_object(raw)) return { ok: false, errors: ['state record must be an object'] }
  const record = normalize_state(raw), errors = state_errors(record)
  return errors.length > 0 ? { ok: false, errors } : { ok: true, record }
}
export const serialize_state = (record = {}) => {
  const checked = validate_state(record)
  return checked.ok ? { ok: true, text: `${JSON.stringify(checked.record)}\n` } : checked
}
const parse_json = (text) => {
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch (error) {
    return { ok: false, errors: [`invalid JSON: ${error.message}`] }
  }
}
export const parse_state = (text) => {
  if (typeof text !== 'string') return { ok: false, errors: ['state text must be a string'] }
  const parsed = parse_json(text)
  return parsed.ok ? validate_state(parsed.value) : parsed
}
export const read_state = async (path, io = {}) => {
  const read = io.read ?? readFile, text = await Promise.resolve().then(() => read(path, { encoding: 'utf8' })).catch(the_error)
  if (text instanceof Error) return { ok: false, errors: [`cannot read ${path}: ${text.message}`] }
  return parse_state(text)
}
export const list_state_files = async (root = DEFAULT_STATE_ROOT, io = {}) => {
  const list = io.readDir ?? readDir, entries = await Promise.resolve().then(() => list(root)).catch(as_empty)
  return (Array.isArray(entries) ? entries : []).map((entry) => (typeof entry === 'string' ? entry : entry?.name))
    .filter((name) => typeof name === 'string' && name.endsWith('.json')).sort()
    .map((name) => `${root}/${name}`)
}
export const read_states = async (root = DEFAULT_STATE_ROOT, io = {}) => {
  const records = [], errors = []
  for (const path of await list_state_files(root, io)) {
    const result = await read_state(path, io)
    if (result.ok) records.push(result.record)
    else errors.push(...result.errors)
  }
  return errors.length > 0 ? { ok: false, records, errors } : { ok: true, records, errors: [] }
}
const random_suffix = () => {
  const bytes = new Uint8Array(6)
  globalThis.crypto.getRandomValues(bytes)
  return [...bytes].map((value) => value.toString(16).padStart(2, '0')).join('')
}
const suffix_of = (io) => (typeof io.suffix === 'function' ? io.suffix() : io.suffix ?? random_suffix())
const parent_of = (path) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
export const write_state = async (path, record, io = {}) => {
  const checked = validate_state(record)
  if (!checked.ok) return checked
  const write = io.write ?? writeFile, move = io.rename ?? rename, remove_file = io.remove ?? remove, make_dir = io.mkdir ?? mkdir
  const temp = `${path}.tmp-${suffix_of(io)}`
  await Promise.resolve().then(() => make_dir(parent_of(path))).catch(the_error)
  const written = await Promise.resolve().then(() => write(temp, `${JSON.stringify(checked.record)}\n`)).catch(the_error)
  if (written instanceof Error) {
    await Promise.resolve().then(() => remove_file(temp)).catch(the_error)
    return { ok: false, errors: [`cannot write ${temp}: ${written.message}`] }
  }
  const moved = await Promise.resolve().then(() => move(temp, path)).catch(the_error)
  if (moved instanceof Error) {
    await Promise.resolve().then(() => remove_file(temp)).catch(the_error)
    return { ok: false, errors: [`cannot replace ${path}: ${moved.message}`] }
  }
  return { ok: true, path, record: checked.record }
}
