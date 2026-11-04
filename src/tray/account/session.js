import { LOGIND_IFACE, LOGIND_PATH, LOGIND_SERVICE } from '../energy/logind.js'
import { prop_value } from '../energy/model.js'

export const SESSION_IFACE = 'org.freedesktop.login1.Session'
export const PROPERTIES_IFACE = 'org.freedesktop.DBus.Properties'

const INTROSPECTABLE = 'org.freedesktop.DBus.Introspectable'
const LOCK_MEMBER = /name\s*=\s*"LockSession"/
const SLASH = '/'

const the_error = (error) => error
const the_text = (value) => String(value ?? '').trim()
const first = (reply) => (Array.isArray(reply) ? reply[0] : reply)

const invoke = (bus, member, signature = '', body = []) =>
  bus
    .call({ destination: LOGIND_SERVICE, path: LOGIND_PATH, interface: LOGIND_IFACE, member, signature, body })
    .catch(the_error)

const as_outcome = async (request) => {
  const reply = await request
  return reply instanceof Error ? reply : null
}

export const lock_session = (bus, id) => as_outcome(invoke(bus, 'LockSession', 's', [id]))
export const terminate_session = (bus, id) => as_outcome(invoke(bus, 'TerminateSession', 's', [id]))

const path_of = (reply) => {
  const value = first(reply)
  return typeof value === 'string' && value.startsWith(SLASH) ? value : null
}

const session_for_pid = async (bus, pid) => {
  const reply = await invoke(bus, 'GetSessionByPID', 'u', [pid])
  return reply instanceof Error ? null : path_of(reply)
}

const session_path = (bus, pid) => (pid === null ? null : session_for_pid(bus, pid))

const number_of = (value) => {
  const raw = Array.isArray(value) ? value[0] : value
  return Number.isFinite(Number(raw)) ? Number(raw) : 0
}

const seat_of = (value) => (Array.isArray(value) ? the_text(value[0]) : the_text(value))

const session_of = (path, props) => ({
  path,
  id: the_text(prop_value(props, 'Id')),
  user: the_text(prop_value(props, 'Name')),
  uid: number_of(prop_value(props, 'User')),
  seat: seat_of(prop_value(props, 'Seat')),
  tty: the_text(prop_value(props, 'TTY')),
  display: the_text(prop_value(props, 'Display')),
  type: the_text(prop_value(props, 'Type')),
  class_name: the_text(prop_value(props, 'Class')),
  active: prop_value(props, 'Active') === true,
  locked: prop_value(props, 'LockedHint') === true,
})

export const read_session = async (bus, pid) => {
  const path = await session_path(bus, pid)
  if (path === null) return null
  const props = await bus
    .get_all_properties({ destination: LOGIND_SERVICE, path, interface: SESSION_IFACE })
    .catch(the_error)
  return props instanceof Error ? null : session_of(path, props)
}

export const read_lock_capability = async (bus) => {
  const reply = await bus
    .call({ destination: LOGIND_SERVICE, path: LOGIND_PATH, interface: INTROSPECTABLE, member: 'Introspect' })
    .catch(the_error)
  return reply instanceof Error ? false : LOCK_MEMBER.test(String(first(reply) ?? ''))
}

export const watch_manager = (bus, handler) =>
  bus.on(
    { type: 'signal', path: LOGIND_PATH, interface: PROPERTIES_IFACE, member: 'PropertiesChanged' },
    handler,
  )

export const watch_session = (bus, path, handler) =>
  bus.on(
    { type: 'signal', path, interface: PROPERTIES_IFACE, member: 'PropertiesChanged' },
    handler,
  )
