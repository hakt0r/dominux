// parking — parked session servers kept on their VTs for fast user switching.
// A parked session keeps its own display, lock and cookie; a later login must
// allocate a fresh cookie pair rather than reuse a parked session's files.

import { mkdir, readDir, readFile, remove, rename, writeFile } from 'rt:io'
import { DEFAULT_PROFILE, VT_MODES, is_seat_id } from './model.js'

export const DEFAULT_RUN_DIR = '/run/dominux'
export const PARKED_PREFIX = 'parked-'
export const PARKED_SUFFIX = '.json'

const LOCK_FILE = /^parked-(\d+)\.json$/
const the_error = (error) => error
const as_empty = () => []
const is_object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const is_text = (value) => typeof value === 'string' && value.trim() !== ''
const is_pid = (value) => Number.isInteger(value) && value > 0
const optional_path = (value) => value === null || is_text(value)
const optional_text = (value) => value === null || is_text(value)
const optional_uid = (value) => value === null || (Number.isInteger(value) && value >= 0)

export const parked_session_path = (seat, display, runDir = DEFAULT_RUN_DIR) =>
  `${runDir}/seats/${seat}/${PARKED_PREFIX}${display}${PARKED_SUFFIX}`

export const display_of_parked = (name) => {
  const value = typeof name === 'string' ? name : name?.name ?? ''
  const base = value.slice(value.lastIndexOf('/') + 1)
  const match = LOCK_FILE.exec(base)
  return match === null ? null : Number(match[1])
}

export const is_parked_file = (name) => display_of_parked(name) !== null

export const normalize_parked = (raw = {}) => {
  const source = is_object(raw) ? raw : {}
  return {
    seat: source.seat ?? '',
    sessionId: source.sessionId ?? '',
    display: source.display ?? null,
    vt: source.vt ?? null,
    vtMode: source.vtMode ?? 'handover',
    profile: source.profile ?? DEFAULT_PROFILE,
    serverPid: source.serverPid ?? null,
    uid: source.uid ?? null,
    cookieRoot: source.cookieRoot ?? null,
    cookieUser: source.cookieUser ?? null,
    displayFile: source.displayFile ?? null,
    log: source.log ?? null,
    logindSessionId: source.logindSessionId ?? null,
    lease: source.lease ?? null,
    parkedAt: source.parkedAt ?? null,
  }
}

const parked_errors = (record) => {
  const errors = []
  if (!is_seat_id(record.seat)) errors.push('seat must be a valid seat id')
  if (!is_text(record.sessionId)) errors.push('sessionId must be a non-empty string')
  if (!(Number.isInteger(record.display) && record.display >= 0)) errors.push('display must be a non-negative integer')
  if (record.vt !== null && !(Number.isInteger(record.vt) && record.vt >= 1)) errors.push('vt must be null or a positive integer')
  if (!VT_MODES.includes(record.vtMode)) errors.push(`vtMode must be one of ${VT_MODES.join(', ')}`)
  if (!is_text(record.profile)) errors.push('profile must be a non-empty string')
  if (!is_pid(record.serverPid)) errors.push('serverPid must be a positive integer')
  if (!optional_uid(record.uid)) errors.push('uid must be null or a non-negative integer')
  for (const key of ['cookieRoot', 'cookieUser', 'displayFile', 'log']) {
    if (!optional_path(record[key])) errors.push(`${key} must be null or a non-empty string`)
  }
  if (!optional_text(record.logindSessionId)) errors.push('logindSessionId must be null or a non-empty string')
  if (!optional_text(record.parkedAt)) errors.push('parkedAt must be null or a non-empty string')
  if (record.lease !== null && !is_object(record.lease)) errors.push('lease must be null or an object')
  return errors
}

export const validate_parked = (raw = {}) => {
  if (!is_object(raw)) return { ok: false, errors: ['parked session must be an object'] }
  const record = normalize_parked(raw)
  const errors = parked_errors(record)
  return errors.length > 0 ? { ok: false, errors } : { ok: true, record }
}

export const serialize_parked = (raw = {}) => {
  const checked = validate_parked(raw)
  if (!checked.ok) return checked
  return { ok: true, text: `${JSON.stringify(checked.record)}\n` }
}

const parse_json = (text) => {
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch (error) {
    return { ok: false, errors: [`invalid parked session JSON: ${error.message}`] }
  }
}

export const parse_parked = (text) => {
  if (typeof text !== 'string') return { ok: false, errors: ['parked session text must be a string'] }
  const parsed = parse_json(text)
  if (!parsed.ok) return parsed
  return validate_parked(parsed.value)
}

export const read_parked = async (path, io = {}) => {
  const read = io.read ?? readFile
  const text = await Promise.resolve().then(() => read(path, { encoding: 'utf8' })).catch(the_error)
  if (text instanceof Error) return { ok: false, errors: [`cannot read ${path}: ${text.message}`] }
  return parse_parked(text)
}

const parent_of = (path) => path.slice(0, Math.max(0, path.lastIndexOf('/')))

export const write_parked = async (path, raw, io = {}) => {
  const checked = validate_parked(raw)
  if (!checked.ok) return checked
  const write = io.write ?? writeFile
  const move = io.rename ?? rename
  const remove_file = io.remove ?? remove
  const make_dir = io.mkdir ?? mkdir
  const temp = `${path}.tmp-${io.suffix ?? 'parked'}`
  await Promise.resolve().then(() => make_dir(parent_of(path))).catch(the_error)
  const written = await Promise.resolve().then(() => write(temp, `${JSON.stringify(checked.record)}\n`)).catch(the_error)
  if (written instanceof Error) return { ok: false, errors: [`cannot write ${temp}: ${written.message}`] }
  const moved = await Promise.resolve().then(() => move(temp, path)).catch(the_error)
  if (moved instanceof Error) {
    await Promise.resolve().then(() => remove_file(temp)).catch(the_error)
    return { ok: false, errors: [`cannot replace ${path}: ${moved.message}`] }
  }
  return { ok: true, path, record: checked.record }
}

export const remove_parked = async (path, io = {}) => {
  const remove_file = io.remove ?? remove
  await Promise.resolve().then(() => remove_file(path)).catch(the_error)
  return { ok: true, path }
}

export const list_parked = async (seat, runDir = DEFAULT_RUN_DIR, io = {}) => {
  const read = io.readDir ?? readDir
  const entries = await Promise.resolve().then(() => read(`${runDir}/seats/${seat}`)).catch(as_empty)
  const records = []
  const errors = []
  for (const entry of Array.isArray(entries) ? entries : []) {
    const name = typeof entry === 'string' ? entry : entry?.name
    if (display_of_parked(name) === null) continue
    const result = await read_parked(`${runDir}/seats/${seat}/${name}`, io)
    if (result.ok) records.push(result.record)
    else errors.push(...result.errors)
  }
  records.sort((left, right) => left.vt - right.vt || left.display - right.display)
  return errors.length > 0 ? { ok: false, records, errors } : { ok: true, records, errors: [] }
}

export const cookie_paths_of = (cookies) => {
  if (cookies === null || cookies === undefined) return []
  if (Array.isArray(cookies)) return cookies.flatMap(cookie_paths_of)
  const paths = [cookies.root ?? cookies.cookieRoot, cookies.user ?? cookies.cookieUser]
  return paths.filter((path) => typeof path === 'string' && path !== '')
}

export const check_fresh_cookies = (previous, next) => {
  const prev = new Set(cookie_paths_of(previous))
  const paths = cookie_paths_of(next)
  const errors = []
  if (paths.length === 0) errors.push('a login needs a fresh cookie pair')
  if (new Set(paths).size !== paths.length) errors.push('root and user cookies must be distinct files')
  for (const path of paths) if (prev.has(path)) errors.push(`cookie ${path} is already in use by a parked session`)
  return errors.length > 0 ? { ok: false, errors } : { ok: true }
}

export const park_policy = ({ vtMode = 'handover', fastSwitch = false } = {}) => {
  const park = fastSwitch === true && vtMode !== 'none'
  return {
    park,
    keepServer: park,
    keepCookies: park,
    keepDisplay: park,
    releaseMaster: park && vtMode === 'handover',
    activateOnResume: park && vtMode !== 'none',
  }
}

export const resume_target = (record) => {
  if (record === null || typeof record !== 'object') return null
  return {
    seat: record.seat,
    sessionId: record.sessionId,
    display: record.display,
    vt: record.vt,
    vtMode: record.vtMode,
    logindSessionId: record.logindSessionId ?? null,
  }
}

export const parked_for_vt = (records, vt) =>
  (Array.isArray(records) ? records : []).find((record) => record.vt === vt) ?? null
