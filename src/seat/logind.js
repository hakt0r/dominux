import { the_error } from '../async.js'
import { is_object } from './model.js'
export const LOGIND_SERVICE = 'org.freedesktop.login1',
  LOGIND_PATH = '/org/freedesktop/login1',
  LOGIND_MANAGER = 'org.freedesktop.login1.Manager'
export const LOGIND_SEAT = 'org.freedesktop.login1.Seat',
  LOGIND_SESSION = 'org.freedesktop.login1.Session',
  SEAT_PATH_PREFIX = '/org/freedesktop/login1/seat/'
export const SESSION_PATH_PREFIX = '/org/freedesktop/login1/session/'
const SEAT_PROPERTIES = ['Id', 'ActiveSession', 'Sessions', 'CanGraphical', 'CanMultiSession']
const SESSION_PROPERTIES = ['Seat', 'VTNr', 'Display', 'Active', 'State', 'User', 'Remote'],
  PAUSE_TYPES = ['pause', 'force', 'gone']
export const PAUSE_DEVICE = 'PauseDevice', RESUME_DEVICE = 'ResumeDevice'

const is_uint = (value) => Number.isInteger(value) && value >= 0,
  is_pid = (value) => Number.isInteger(value) && value > 0 && value <= 0xffffffff
const is_name = (value) => typeof value === 'string' && value.trim() !== '' && !value.includes('\0')
const is_path = (value) => typeof value === 'string' && value.startsWith('/') && !value.includes('\0'),
  ok = (fields = {}) => ({ ok: true, ...fields })
const fail = (errors) => ({ ok: false, errors: Array.isArray(errors) ? errors : [errors] })
const path_ref = (value) => is_object(value) ? (is_path(value.path) ? value.path : value.id) : value
const escape_element = (text) => /^[0-9]/.test(text) ? `_${text.charCodeAt(0).toString(16)}${text.slice(1)}` : text
const object_path = (value, prefix) => {
  const ref = path_ref(value)
  if (is_path(ref)) return ref
  return is_name(ref) ? `${prefix}${escape_element(ref.trim())}` : null
}
export const seat_path = (seat) => object_path(seat, SEAT_PATH_PREFIX),
  session_path = (session) => object_path(session, SESSION_PATH_PREFIX)
const manager_call = (member, signature, body) => ({
  destination: LOGIND_SERVICE,
  path: LOGIND_PATH,
  interface: LOGIND_MANAGER,
  member,
  signature,
  body,
})
const session_call = (path, member, signature, body) => ({
  destination: LOGIND_SERVICE,
  path,
  interface: LOGIND_SESSION,
  member,
  signature,
  body,
})
export const list_seats_call = () => ok({ request: manager_call('ListSeats', '', []) })
const named_call = (member, signature, field, id) =>
  is_name(id) ? ok({ request: manager_call(member, signature, [id]) }) : fail(`${field} must be a non-empty string`)
export const get_seat_call = (id) => named_call('GetSeat', 's', 'seat id', id)
export const activate_session_call = (id) => named_call('ActivateSession', 's', 'session id', id)
export const terminate_session_call = (id) => named_call('TerminateSession', 's', 'session id', id),
  get_session_by_pid_call = (pid) =>
    is_pid(pid)
      ? ok({ request: manager_call('GetSessionByPID', 'u', [pid]) })
      : fail('pid must be a positive 32-bit integer')
const session_call_checked = (session, member, signature, body) => {
  const path = session_path(session)
  return path === null
    ? fail(`invalid session ${JSON.stringify(session)}`)
    : ok({ request: session_call(path, member, signature, body) })
}
export const take_control_call = (session, force = false) =>
  typeof force !== 'boolean'
    ? fail('TakeControl force must be a boolean')
    : session_call_checked(session, 'TakeControl', 'b', [force])
export const release_control_call = (session) => session_call_checked(session, 'ReleaseControl', '', [])
const device_call = (member, session, major, minor) =>
  !is_uint(major) || !is_uint(minor)
    ? fail('device major/minor must be non-negative integers')
    : session_call_checked(session, member, 'uu', [major, minor])
export const take_device_call = (session, major, minor) => device_call('TakeDevice', session, major, minor)
export const release_device_call = (session, major, minor) => device_call('ReleaseDevice', session, major, minor)
const property_options = (path, iface, properties, name) => {
  if (path === null || !is_path(path)) return fail('invalid object path')
  if (!properties.includes(name)) return fail(`unknown property ${JSON.stringify(name)}`)
  return ok({ options: { destination: LOGIND_SERVICE, path, interface: iface, name } })
}
export const seat_property_options = (seat, name) =>
  property_options(seat_path(seat), LOGIND_SEAT, SEAT_PROPERTIES, name)
export const session_property_options = (session, name) =>
  property_options(session_path(session), LOGIND_SESSION, SESSION_PROPERTIES, name)
export const parse_list_seats = (reply) => {
  if (reply instanceof Error) return fail(reply.message)
  if (!Array.isArray(reply) || !Array.isArray(reply[0])) return fail('ListSeats reply must hold a seat path array')
  if (!reply[0].every(is_path)) return fail('ListSeats returned an invalid object path')
  return ok({ seats: [...reply[0]] })
}
const parse_path_reply = (reply, label) => {
  if (reply instanceof Error) return fail(reply.message)
  if (!Array.isArray(reply) || !is_path(reply[0])) return fail(`${label} reply must hold an object path`)
  return ok({ path: reply[0] })
}
export const parse_get_seat = (reply) => parse_path_reply(reply, 'GetSeat'),
  parse_get_session_by_pid = (reply) => parse_path_reply(reply, 'GetSessionByPID')
export const parse_void_reply = (reply, label = 'call') => {
  if (reply instanceof Error) return fail(reply.message)
  return Array.isArray(reply) ? ok({}) : fail(`${label} reply must be a body array`)
}
const unwrap = (
  value,
) => (is_object(value) && typeof value.signature === 'string' && 'value' in value ? value.value : value)
const prop_of = (
  props,
  name,
) => (props instanceof Map ? unwrap(props.get(name)) : is_object(props) ? unwrap(props[name]) : undefined)
const parse_pair = (value, label) => {
  if (!Array.isArray(value) || value.length !== 2) return fail(`${label} must be a pair`)
  const [id, path] = value
  if (typeof id !== 'string' || typeof path !== 'string') return fail(`${label} must hold strings`)
  if (id !== '' && !is_path(path)) return fail(`${label} path must be an object path`)
  return ok({ pair: id === '' ? null : { id, path } })
}
const pair_or_null = (props, name, label, errors) => {
  const value = prop_of(props, name)
  if (value === undefined) return null
  const parsed = parse_pair(value, label)
  if (!parsed.ok) errors.push(...parsed.errors)
  return parsed.ok ? parsed.pair : null
}
const bool_prop = (props, name, errors) => {
  const value = prop_of(props, name)
  if (value !== undefined && typeof value !== 'boolean') errors.push(`${name} must be a boolean`)
  return value === true
}
export const parse_seat_properties = (props) => {
  const errors = [], id = prop_of(props, 'Id')
  if (typeof id !== 'string' || id.trim() === '') errors.push('Id must be a non-empty string')
  const activeSession = pair_or_null(props, 'ActiveSession', 'ActiveSession', errors),
    raw_sessions = prop_of(props, 'Sessions'),
    sessions = []
  if (raw_sessions !== undefined) {
    if (!Array.isArray(raw_sessions)) errors.push('Sessions must be an array')
    else {for (const item of raw_sessions) {
        const parsed = parse_pair(item, 'Sessions entry')
        if (!parsed.ok) errors.push(...parsed.errors)
        else if (parsed.pair !== null) sessions.push(parsed.pair)
      }}
  }
  const canGraphical = bool_prop(props, 'CanGraphical', errors),
    canMultiSession = bool_prop(props, 'CanMultiSession', errors)
  return errors.length > 0
    ? fail(errors)
    : ok({ seat: { id: id.trim(), activeSession, sessions, canGraphical, canMultiSession } })
}
export const parse_session_properties = (props) => {
  const errors = [], seat = pair_or_null(props, 'Seat', 'Seat', errors), vt_raw = prop_of(props, 'VTNr')
  if (vt_raw !== undefined && !is_uint(vt_raw)) errors.push('VTNr must be an unsigned integer')
  const display_raw = prop_of(props, 'Display')
  if (display_raw !== undefined && typeof display_raw !== 'string') errors.push('Display must be a string')
  const active_raw = prop_of(props, 'Active')
  if (active_raw !== undefined && typeof active_raw !== 'boolean') errors.push('Active must be a boolean')
  const state_raw = prop_of(props, 'State')
  if (state_raw !== undefined && typeof state_raw !== 'string') errors.push('State must be a string')
  const user_raw = prop_of(props, 'User')
  let user = null
  if (user_raw !== undefined) {
    if (!Array.isArray(user_raw) || user_raw.length !== 2) errors.push('User must be a (uid, path) pair')
    else if (!is_uint(user_raw[0])) errors.push('User uid must be a non-negative integer')
    else if (!is_path(user_raw[1])) errors.push('User path must be an object path')
    else user = { uid: user_raw[0], path: user_raw[1] }
  }
  const remote_raw = prop_of(props, 'Remote')
  if (remote_raw !== undefined && typeof remote_raw !== 'boolean') errors.push('Remote must be a boolean')
  if (errors.length > 0) return fail(errors)
  return ok({
    session: {
      seat,
      vt: typeof vt_raw === 'number' && vt_raw > 0 ? vt_raw : null,
      display: typeof display_raw === 'string' && display_raw !== '' ? display_raw : null,
      active: active_raw === true,
      state: typeof state_raw === 'string' ? state_raw : '',
      user,
      remote: remote_raw === true,
    },
  })
}
const send = (bus, request) => Promise.resolve().then(() => bus.call(request)).catch(the_error)
const call_built = async (bus, built, parse) => (built.ok ? parse(await send(bus, built.request)) : built)
export const list_seats = (bus) => call_built(bus, list_seats_call(), parse_list_seats)
export const get_seat = (bus, id) => call_built(bus, get_seat_call(id), parse_get_seat)
export const get_session_by_pid = (bus, pid) => call_built(bus, get_session_by_pid_call(pid), parse_get_session_by_pid)
const void_of = (bus, built, label) => call_built(bus, built, (reply) => parse_void_reply(reply, label))
export const activate_session = (bus, id) => void_of(bus, activate_session_call(id), 'ActivateSession')
export const terminate_session = (bus, id) => void_of(bus, terminate_session_call(id), 'TerminateSession')
export const take_control = (bus, session, force = false) =>
  void_of(bus, take_control_call(session, force), 'TakeControl')
export const release_control = (bus, session) => void_of(bus, release_control_call(session), 'ReleaseControl')
export const release_device = (bus, session, major, minor) =>
  void_of(bus, release_device_call(session, major, minor), 'ReleaseDevice')
const read_property = async (bus, options) => {
  if (typeof bus?.get_property !== 'function') return fail('bus has no get_property')
  const value = await Promise.resolve().then(() => bus.get_property(options)).catch(the_error)
  return value instanceof Error ? fail(value.message) : ok({ value })
}
const read_object_properties = async (bus, names, options_of, parse) => {
  const results = await Promise.all(names.map(async (name) => {
    const built = options_of(name)
    if (!built.ok) return { name, ...built }
    const read = await read_property(bus, built.options)
    return read.ok ? { name, ok: true, value: read.value } : { name, ...read }
  }))
  const errors = results.filter((result) => !result.ok).map((result) => `${result.name}: ${result.errors[0]}`)
  return errors.length > 0 ? fail(errors) : parse(new Map(results.map((result) => [result.name, result.value])))
}
export const get_seat_property = async (bus, seat, name) => {
  const built = seat_property_options(seat, name)
  return built.ok ? read_property(bus, built.options) : built
}
export const get_session_property = async (bus, session, name) => {
  const built = session_property_options(session, name)
  return built.ok ? read_property(bus, built.options) : built
}
export const read_seat = async (bus, seat) => {
  const path = seat_path(seat)
  if (path === null) return fail(`invalid seat ${JSON.stringify(seat)}`)
  const read = await read_object_properties(
    bus,
    SEAT_PROPERTIES,
    (name) => seat_property_options(path, name),
    parse_seat_properties,
  )
  return read.ok ? ok({ seat: { path, ...read.seat } }) : read
}
export const read_session = async (bus, session) => {
  const path = session_path(session)
  if (path === null) return fail(`invalid session ${JSON.stringify(session)}`)
  const read = await read_object_properties(
    bus,
    SESSION_PROPERTIES,
    (name) => session_property_options(path, name),
    parse_session_properties,
  )
  if (!read.ok) return read
  const id = path.startsWith(SESSION_PATH_PREFIX) ? path.slice(SESSION_PATH_PREFIX.length) : path
  return ok({ session: { path, id, ...read.session } })
}
export const fd_token = (
  index,
) => (is_uint(index) ? ok({ token: { index } }) : fail('fd token index must be a non-negative integer'))
export const resolve_fd_token = (token, fds = []) => {
  const index = is_object(token) ? token.index : token
  if (!is_uint(index)) return fail('fd token must carry a non-negative index')
  if (!Array.isArray(fds)) return fail('fds must be an array')
  if (index >= fds.length) return fail(`fd token index ${index} is not in the received descriptors`)
  if (!is_uint(fds[index])) return fail(`fd at index ${index} is not a descriptor`)
  return ok({ fd: fds[index], index })
}
export const parse_take_device = (reply, fds = []) => {
  if (reply instanceof Error) return fail(reply.message)
  if (!Array.isArray(reply) || reply.length < 2) return fail('TakeDevice must return an fd index and paused flag')
  const [index, paused] = reply
  if (!is_uint(index)) return fail('TakeDevice fd index must be a non-negative integer')
  if (typeof paused !== 'boolean') return fail('TakeDevice paused flag must be a boolean')
  const resolved = resolve_fd_token({ index }, fds)
  return resolved.ok ? ok({ fd: resolved.fd, fdIndex: index, token: { index }, paused }) : resolved
}
export const take_device = async (bus, session, major, minor, options = {}) => {
  const built = take_device_call(session, major, minor)
  if (!built.ok) return built
  const reply =
    await (typeof bus?.call_with_fds === 'function'
      ? Promise.resolve().then(() => bus.call_with_fds(built.request)).catch(the_error)
      : send(bus, built.request))
  const body = Array.isArray(reply) ? reply : reply?.body
  const fds = Array.isArray(reply) ? (options.fds ?? []) : (Array.isArray(reply?.fds) ? reply.fds : (options.fds ?? []))
  const parsed = Array.isArray(body) ? parse_take_device(body, fds) : parse_take_device(reply, fds)
  if (!Array.isArray(body) || !parsed.ok) return parsed
  return ok({
    device: { major, minor },
    fd: parsed.fd,
    fdIndex: parsed.fdIndex,
    token: parsed.token,
    paused: parsed.paused,
  })
}
export const parse_pause_device = (body) => {
  if (body instanceof Error) return fail(body.message)
  if (!Array.isArray(body) || body.length < 3) return fail('PauseDevice must carry major, minor and type')
  const [major, minor, type] = body
  if (!is_uint(major) || !is_uint(minor)) return fail('PauseDevice major/minor must be non-negative integers')
  if (!PAUSE_TYPES.includes(type)) return fail(`PauseDevice type must be one of ${PAUSE_TYPES.join(', ')}`)
  return ok({ pause: { major, minor, type } })
}
export const parse_resume_device = (body, fds = []) => {
  if (body instanceof Error) return fail(body.message)
  if (!Array.isArray(body) || body.length < 3) return fail('ResumeDevice must carry major, minor and an fd index')
  const [major, minor, index] = body
  if (!is_uint(major) || !is_uint(minor)) return fail('ResumeDevice major/minor must be non-negative integers')
  const resolved = resolve_fd_token({ index }, fds)
  return resolved.ok ? ok({ resume: { major, minor, fd: resolved.fd, fdIndex: index, token: { index } } }) : resolved
}
export const pause_decision = (pause) => {
  if (!is_object(pause) || !is_uint(pause.major) || !is_uint(pause.minor)) {
    return fail('pause major/minor must be non-negative integers')
  }
  if (!PAUSE_TYPES.includes(pause.type)) return fail(`unknown pause type ${JSON.stringify(pause.type)}`)
  if (pause.type === 'gone') return ok({ action: 'close', release: false, close: true, wait: false })
  return pause.type === 'force'
    ? ok({ action: 'release', release: true, close: false, wait: false })
    : ok({ action: 'release', release: true, close: false, wait: true })
}
export const resume_decision = (resume) => {
  if (!is_object(resume) || !is_uint(resume.major) || !is_uint(resume.minor)) {
    return fail('resume major/minor must be non-negative integers')
  }
  if (!is_uint(resume.fd)) return fail('resume needs a received fd')
  return ok({ action: 'resume', fd: resume.fd, resumed: true })
}
const id_of = (value, prefix) => {
  if (typeof value === 'string') return value.trim()
  if (!is_object(value)) return ''
  if (typeof value.id === 'string') return value.id.trim()
  return is_path(value.path) && value.path.startsWith(prefix) ? value.path.slice(prefix.length) : ''
}
export const may_take_control = (session, options = {}) => {
  if (!is_object(session)) return fail('no session')
  const id = id_of(session, SESSION_PATH_PREFIX)
  if (id === '') return fail('session has no id')
  if (session.remote === true) return fail('remote session cannot take local devices')
  const session_seat = id_of(session.seat, SEAT_PATH_PREFIX)
  if (session_seat === '') return fail('session is not attached to a seat')
  if (options.seat !== undefined && options.seat !== null) {
    const wanted = id_of(options.seat, SEAT_PATH_PREFIX)
    if (wanted !== '' && wanted !== session_seat) return fail('session is not on this seat')
  }
  const active_ok = is_object(options.seat) && options.seat.activeSession !== undefined
    ? id_of(options.seat.activeSession, SESSION_PATH_PREFIX) === id
    : session.active === true
  if (!active_ok) return fail('session is not active')
  const controller = options.controller === undefined || options.controller === null
    ? null
    : id_of(options.controller, SESSION_PATH_PREFIX)
  if (controller !== null && controller !== id && options.force !== true) {
    return fail('session is already controlled by another session')
  }
  return ok({})
}
export const may_take_device = (session, options = {}) => {
  if (!is_uint(options.major) || !is_uint(options.minor)) {
    return fail('device major/minor must be non-negative integers')
  }
  if (!is_object(session)) return fail('no session')
  const controller = options.controller === undefined || options.controller === null
    ? id_of(session, SESSION_PATH_PREFIX)
    : id_of(options.controller, SESSION_PATH_PREFIX)
  const allowed = may_take_control(session, { seat: options.seat, controller, force: false })
  if (!allowed.ok) return allowed
  if (
    options.deviceSeat !== undefined && options.deviceSeat !== null &&
    id_of(options.deviceSeat, SEAT_PATH_PREFIX) !== id_of(session.seat, SEAT_PATH_PREFIX)
  ) {
    return fail('device does not belong to session seat')
  }
  return ok({})
}
export const watch_device_signals = (bus, session, handlers = {}) => {
  if (typeof bus?.on !== 'function') return fail('bus has no on')
  const path = session_path(session)
  if (path === null) return fail(`invalid session ${JSON.stringify(session)}`)
  const deliver = (message, parse, on_value) => {
    const body = Array.isArray(message) ? message : message?.body,
      fds = is_object(message) && Array.isArray(message.fds) ? message.fds : []
    const parsed = parse(body, fds)
    if (!parsed.ok) return typeof handlers.on_error === 'function' ? handlers.on_error(parsed) : undefined
    return typeof on_value === 'function' ? on_value(parsed, message) : undefined
  }
  const off_pause = bus.on(
    { type: 'signal', path, interface: LOGIND_SESSION, member: PAUSE_DEVICE },
    (message) =>
      deliver(message, (body) => parse_pause_device(body), (parsed, msg) => handlers.on_pause?.(parsed.pause, msg)),
  )
  const off_resume = bus.on(
    { type: 'signal', path, interface: LOGIND_SESSION, member: RESUME_DEVICE },
    (message) => deliver(message, parse_resume_device, (parsed, msg) => handlers.on_resume?.(parsed.resume, msg)),
  )
  return ok({
    close: () => {
      if (typeof off_pause === 'function') off_pause()
      if (typeof off_resume === 'function') off_resume()
    },
  })
}
