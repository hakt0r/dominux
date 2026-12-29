import { chmod, mkdir, remove } from 'rt:io'
import { DEFAULT_PROFILE, DEFAULT_VT_MODE, is_seat_id, session_id, VT_MODES } from '../../src/seat/model.js'
import { the_error } from '../../src/async.js'
export const DEFAULT_SEAT_ID = 'seat0'
export const DEFAULT_DISPLAY = 1
export const DEFAULT_VT = 1
export const DEFAULT_RUN_DIR = '/run/dominux'
const the_string = (value) => (typeof value === 'string' ? value.trim() : '')
const display_text = (value) => String(value).replace(/^:/, '').split('.')[0]
export const display_of = (value) => {
  if (value === undefined || value === null || value === '') return null
  return /^\d+$/.test(display_text(value)) ? Number.parseInt(display_text(value), 10) : null
}
export const vt_of = (value) => {
  if (value === undefined || value === null || value === '' || value === 'none') return null
  const number = Number(value)
  return Number.isInteger(number) && number >= 1 ? number : null
}
const mode_of = (value) => (VT_MODES.includes(value) ? value : DEFAULT_VT_MODE)
const seat_id_of = (value) => (is_seat_id(value) ? value : DEFAULT_SEAT_ID)
export const seat_paths = (id, runDir = DEFAULT_RUN_DIR) => {
  const seatDir = `${runDir}/seats/${id}`
  return {
    runDir,
    seatDir,
    stateFile: `${runDir}/seats/${id}.json`,
    authDir: `${seatDir}/auth`,
    cookieRootPrefix: `${seatDir}/auth/root-`,
    cookieUserPrefix: `${seatDir}/auth/user-`,
    displayFile: `${seatDir}/display.json`,
    log: `${seatDir}/dm-server.log`,
  }
}
const finish_descriptor = ({ id, display, vt, vtMode, profile, runDir }) => ({
  id,
  seat: id,
  display,
  vt,
  vtMode,
  profile,
  ...seat_paths(id, runDir),
  sessionId: session_id({ profile, id, display }),
})
const fallback_vt = (vtMode, explicit) => {
  const parsed = vt_of(explicit)
  if (parsed !== null) return parsed
  return vtMode === 'none' ? null : DEFAULT_VT
}
const profile_of = (value) => the_string(value) || DEFAULT_PROFILE
const root_of = (...values) => values.map(the_string).find((value) => value !== '') || DEFAULT_RUN_DIR
const seat_vt_mode = (raw) => mode_of(raw.vtMode)
const descriptor_from_seat = (raw, runDir) => {
  const id = seat_id_of(raw.id ?? raw.seat)
  const display = display_of(raw.display) ?? DEFAULT_DISPLAY
  const vtMode = seat_vt_mode(raw)
  const explicit = raw.vt === undefined || raw.vt === null || raw.vt === '' ? null : vt_of(raw.vt)
  const vt = explicit !== null ? explicit : vtMode === 'none' ? null : DEFAULT_VT
  const profile = profile_of(raw.profile)
  const root = root_of(runDir, raw.runDir)
  return finish_descriptor({ id, display, vt, vtMode, profile, runDir: root })
}
const descriptor_from_flags = ({ flags, state, env, runDir }) => {
  const id = seat_id_of(the_string(flags.seat) || the_string(state.seat))
  const display = display_of(flags.display ?? state.display) ?? DEFAULT_DISPLAY
  const vtMode = mode_of(flags.vtMode ?? state.vtMode)
  const vt = fallback_vt(vtMode, flags.vt ?? state.vt ?? env.XDG_VTNR)
  const profile = the_string(flags.session) || the_string(state.session) || DEFAULT_PROFILE
  const root = root_of(runDir, flags.runDir)
  return finish_descriptor({ id, display, vt, vtMode, profile, runDir: root })
}
export const seat_descriptor = ({ flags = {}, state = {}, env = {}, runDir = null, seat = null } = {}) => {
  if (seat !== null && typeof seat === 'object') return descriptor_from_seat(seat, runDir)
  return descriptor_from_flags({ flags, state, env, runDir })
}
export const pam_tty_of = (seat) => (seat.vt === null ? '' : `/dev/tty${seat.vt}`)
export const SEAT_DIR_MODE = 0o1777
export const prepare_seat_dir = async (seat, io = {}) => {
  if (typeof seat?.seatDir !== 'string' || seat.seatDir === '') return null
  const make = io.mkdir ?? mkdir, mode = io.chmod ?? chmod
  await Promise.resolve().then(() => make(seat.seatDir)).catch(the_error)
  await Promise.resolve().then(() => mode(seat.seatDir, SEAT_DIR_MODE)).catch(the_error)
  return seat.seatDir
}
export const clear_display_file = async (seat, io = {}) => {
  if (typeof seat?.displayFile !== 'string' || seat.displayFile === '') return null
  const drop = io.remove ?? remove
  await Promise.resolve().then(() => drop(seat.displayFile)).catch(the_error)
  await Promise.resolve().then(() => drop(`${seat.displayFile}.tmp`)).catch(the_error)
  return seat.displayFile
}
const add_if = (env, key, value, present = value !== null && value !== undefined && value !== '') => {
  if (present) env[key] = String(value)
  return env
}
export const seat_environment = (seat) => {
  const env = { XDG_SEAT: seat.id, DOMINUX_VT_MODE: seat.vtMode }
  add_if(env, 'DOMINUX_DISPLAY', seat.displayFile, typeof seat.displayFile === 'string' && seat.displayFile !== '')
  add_if(env, 'DOMINUX_SESSION_ID', seat.sessionId, typeof seat.sessionId === 'string' && seat.sessionId !== '')
  add_if(env, 'XDG_VTNR', seat.vt)
  return env
}
