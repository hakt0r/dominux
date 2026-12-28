// runtime — one private runtime directory per seat, session and display. A
// session that is killed must never hand its stale bus or sound socket to the
// next one.

export const session_label = (session, display, seat = null) =>
  seat === null || seat === undefined || seat === '' ? `${session}-${display}` : `${session}-${seat}-${display}`

export const session_runtime = (root, session, display, seat = null) =>
  `${root}/${session_label(session, display, seat)}`

export const session_socket = (runtime) => `${runtime}/i3/ipc-socket`

export const session_seat = (flags = {}, inherited = null) => {
  if (typeof flags.seat === 'string' && flags.seat !== '') return flags.seat
  return inherited === null || inherited === '' ? null : inherited
}

export const session_vt = (flags = {}, inherited = null) => {
  const number = Number(flags.vt ?? inherited)
  return Number.isInteger(number) && number >= 1 ? number : null
}

export const session_seat_env = (session, display, seat, vt) => {
  const env = { DOMINUX_SESSION_ID: session_label(session, display, seat) }
  if (seat !== null) {
    env.DOMINUX_SEAT = seat
    env.XDG_SEAT = seat
  }
  if (vt !== null) env.XDG_VTNR = String(vt)
  return env
}
