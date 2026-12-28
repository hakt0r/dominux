// seat — the per-seat display/VT/session descriptor used by the DM and the
// greeter. Pure: flags, DM state and the environment resolve to paths only.

import { DEFAULT_PROFILE, DEFAULT_VT_MODE, VT_MODES, is_seat_id, session_id } from '../../src/seat/model.js'

export const DEFAULT_SEAT_ID = 'seat0'
export const DEFAULT_DISPLAY = 1
export const DEFAULT_VT = 1
export const DEFAULT_RUN_DIR = '/run/dominux'

const the_string = (value) => (typeof value === 'string' ? value.trim() : '')

export const display_of = (value) => {
  if (value === undefined || value === null || value === '') return null
  const text = String(value).replace(/^:/, '').split('.')[0]
  return /^\d+$/.test(text) ? Number.parseInt(text, 10) : null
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

const finish_descriptor = ({ id, display, vt, vtMode, profile, runDir }) => {
  const paths = seat_paths(id, runDir)
  return {
    id,
    seat: id,
    display,
    vt,
    vtMode,
    profile,
    ...paths,
    sessionId: session_id({ profile, id, display }),
  }
}

const descriptor_from_seat = (raw, runDir) => {
  const id = seat_id_of(raw.id ?? raw.seat)
  const display = display_of(raw.display) ?? DEFAULT_DISPLAY
  const vtMode = mode_of(raw.vtMode)
  const explicit = raw.vt === undefined || raw.vt === null || raw.vt === '' ? null : vt_of(raw.vt)
  const vt = explicit !== null ? explicit : vtMode === 'none' ? null : DEFAULT_VT
  const profile = the_string(raw.profile) || DEFAULT_PROFILE
  const root = the_string(runDir) || the_string(raw.runDir) || DEFAULT_RUN_DIR
  return finish_descriptor({ id, display, vt, vtMode, profile, runDir: root })
}

export const seat_descriptor = ({ flags = {}, state = {}, env = {}, runDir = null, seat = null } = {}) => {
  if (seat !== null && typeof seat === 'object') return descriptor_from_seat(seat, runDir)
  const raw_id = the_string(flags.seat) || the_string(state.seat)
  const id = seat_id_of(raw_id)
  const display = display_of(flags.display ?? state.display) ?? DEFAULT_DISPLAY
  const vtMode = mode_of(flags.vtMode ?? state.vtMode)
  const explicit = flags.vt ?? state.vt ?? env.XDG_VTNR
  const parsed = vt_of(explicit)
  const vt = parsed !== null ? parsed : vtMode === 'none' ? null : DEFAULT_VT
  const profile = the_string(flags.session) || the_string(state.session) || DEFAULT_PROFILE
  const root = the_string(runDir) || the_string(flags.runDir) || DEFAULT_RUN_DIR
  return finish_descriptor({ id, display, vt, vtMode, profile, runDir: root })
}

export const pam_tty_of = (seat) => (seat.vt === null ? '' : `/dev/tty${seat.vt}`)

export const seat_environment = (seat) => {
  const env = { XDG_SEAT: seat.id, DOMINUX_VT_MODE: seat.vtMode }
  if (typeof seat.displayFile === 'string' && seat.displayFile !== '') env.DOMINUX_DISPLAY = seat.displayFile
  if (typeof seat.sessionId === 'string' && seat.sessionId !== '') env.DOMINUX_SESSION_ID = seat.sessionId
  if (seat.vt !== null && seat.vt !== undefined) env.XDG_VTNR = String(seat.vt)
  return env
}
