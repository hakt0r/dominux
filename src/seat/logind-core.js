export const LOGIND_SERVICE = 'org.freedesktop.login1'
export const LOGIND_PATH = '/org/freedesktop/login1'
export const LOGIND_MANAGER = 'org.freedesktop.login1.Manager'
export const LOGIND_SEAT = 'org.freedesktop.login1.Seat'
export const LOGIND_SESSION = 'org.freedesktop.login1.Session'
export const PROPERTIES_IFACE = 'org.freedesktop.DBus.Properties'
export const SEAT_PATH_PREFIX = '/org/freedesktop/login1/seat/'
export const SESSION_PATH_PREFIX = '/org/freedesktop/login1/session/'
export const SEAT_PROPERTIES = Object.freeze(['Id', 'ActiveSession', 'Sessions', 'CanGraphical', 'CanMultiSession'])
export const SESSION_PROPERTIES = Object.freeze(['Seat', 'VTNr', 'Display', 'Active', 'State', 'User', 'Remote'])
export const PAUSE_TYPES = Object.freeze(['pause', 'force', 'gone'])
export const PAUSE_DEVICE = 'PauseDevice'
export const RESUME_DEVICE = 'ResumeDevice'

export const is_object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
export const is_uint = (value) => Number.isInteger(value) && value >= 0
export const is_pid = (value) => Number.isInteger(value) && value > 0 && value <= 0xffffffff
export const is_name = (value) => typeof value === 'string' && value.trim() !== '' && !value.includes('\0')
export const is_path = (value) => typeof value === 'string' && value.startsWith('/') && !value.includes('\0')
export const ok = (fields = {}) => ({ ok: true, ...fields })
export const fail = (errors) => ({ ok: false, errors: Array.isArray(errors) ? errors : [errors] })

const object_path = (value, prefix) => {
  if (is_path(value)) return value
  return is_name(value) ? `${prefix}${value.trim()}` : null
}

export const seat_path = (seat) => object_path(seat, SEAT_PATH_PREFIX)
export const session_path = (session) => object_path(session, SESSION_PATH_PREFIX)

export const manager_call = (member, signature, body) => ({
  destination: LOGIND_SERVICE,
  path: LOGIND_PATH,
  interface: LOGIND_MANAGER,
  member,
  signature,
  body,
})

export const session_call = (path, member, signature, body) => ({
  destination: LOGIND_SERVICE,
  path,
  interface: LOGIND_SESSION,
  member,
  signature,
  body,
})
