// attach — reuse a display another process owns: parse the flag, name the
// socket, and describe a plan that starts components but never a server.

export const DEFAULT_DISPLAY = 1

const DIGITS = /^\d+$/

const has_value = (value) => value !== undefined && value !== null && value !== true && value !== false

export const display_number = (value) => {
  if (!has_value(value)) return null
  const number = String(value).replace(/^:/, '').split('.')[0]
  return DIGITS.test(number) ? Number.parseInt(number, 10) : null
}

export const socket_of = (display) => `/tmp/.X11-unix/X${display}`
export const display_lock = (display) => `/tmp/.X${display}-lock`

export const attach_requested = (flags = {}) =>
  flags.attach === true || has_value(flags.attach) || flags.existing === true

export const attach_display = ({ flags = {}, envDisplay = null } = {}) => {
  if (flags.attach === true) return display_number(envDisplay)
  if (has_value(flags.attach)) return display_number(flags.attach)
  if (flags.existing === true) return display_number(envDisplay)
  return null
}

export const attach_plan = (prepared = {}) => ({
  ...prepared,
  mode: 'attach',
  server: null,
  argv: null,
  release: false,
  lock: false,
})

export const missing_socket = (display) =>
  `dominux: ${socket_of(display)} is missing; start the X server or pass --attach :${display}`
