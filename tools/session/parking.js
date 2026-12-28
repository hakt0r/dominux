import {
  check_fresh_cookies,
  cookie_paths_of,
  list_parked,
  park_policy,
  parked_session_path,
  read_parked,
  remove_parked,
  resume_target,
  write_parked,
} from '../../src/seat/parking.js'
import { attempt } from '../../src/async.js'
export { check_fresh_cookies, park_policy, resume_target }
export const build_parked = (
  {
    seat,
    display,
    vt = null,
    vtMode = 'handover',
    profile = 'dominux',
    sessionId,
    serverPid,
    uid = null,
    cookies = null,
    displayFile = null,
    log = null,
    logindSessionId = null,
    lease = null,
    now = Date.now,
  } = {},
) => ({
  seat,
  sessionId,
  display,
  vt,
  vtMode,
  profile,
  serverPid,
  uid,
  cookieRoot: cookies?.root ?? null,
  cookieUser: cookies?.user ?? null,
  displayFile,
  log,
  logindSessionId,
  lease,
  parkedAt: new Date(now()).toISOString(),
})
const via_logind = async (record, target, logind) => {
  const result = await attempt(() => logind.activate_session(target.logindSessionId))
  if (result instanceof Error) return { ok: false, record, target, errors: [result.message] }
  if (result?.ok === false) return { ok: false, record, target, errors: result.errors ?? ['logind activate failed'] }
  return { ok: true, record, target, via: 'logind' }
}
const via_vt = async (record, target, switch_vt) => {
  const result = await attempt(() => switch_vt(target.vt))
  if (result instanceof Error) return { ok: false, record, target, errors: [result.message] }
  return { ok: result !== false, record, target, via: 'vt' }
}
const activate = async (record, { switch_vt = null, logind = null } = {}) => {
  const target = resume_target(record)
  if (target === null || target.vtMode === 'none') return { ok: true, record, target, via: null }
  if (target.logindSessionId !== null && typeof logind?.activate_session === 'function') {
    return await via_logind(record, target, logind)
  }
  if (target.vt !== null && typeof switch_vt === 'function') return await via_vt(record, target, switch_vt)
  return { ok: true, record, target, via: null }
}
const reused_cookie = async (record, { runDir, store_io }) => {
  if (cookie_paths_of(record).length === 0) return null
  const existing = await list_parked(record.seat, runDir, store_io)
  if (!existing.ok) return new Error(existing.errors.join('; '))
  const fresh = check_fresh_cookies(existing.records, record)
  return fresh.ok ? null : new Error(fresh.errors.join('; '))
}
const park_record = async (record, { runDir, store_io, path_of }) => {
  const reused = await reused_cookie(record, { runDir, store_io })
  if (reused !== null) return reused
  const path = path_of(record?.seat, record?.display)
  const written = await write_parked(path, record, store_io)
  return written.ok === true ? written : new Error((written.errors ?? ['cannot park session']).join('; '))
}
const unpark_record = async (read, path_of, store_io, seat, display) => {
  const record = await read(seat, display)
  if (!record.ok) return record
  await remove_parked(path_of(seat, display), store_io)
  return { ok: true, record: record.record }
}
const resume_record = async (read, seat, display, options) => {
  const found = await read(seat, display)
  if (!found.ok) return { ok: false, errors: found.errors }
  return activate(found.record, options)
}
export const create_park_registry = ({ runDir = '/run/dominux', io = {} } = {}) => {
  const store_io = { ...io, suffix: io.suffix ?? 'park-registry' }
  const path_of = (seat, display) => parked_session_path(seat, display, runDir)
  const context = { runDir, store_io, path_of }
  const read = (seat, display) => read_parked(path_of(seat, display), store_io)
  const list = (seat) => list_parked(seat, runDir, store_io)
  const park = (record) => park_record(record, context)
  const unpark = (seat, display) => unpark_record(read, path_of, store_io, seat, display)
  const resume = (seat, display, options = {}) => resume_record(read, seat, display, options)
  return { path_of, park, read, list, unpark, resume }
}
