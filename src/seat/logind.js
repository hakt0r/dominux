import {
  LOGIND_SEAT,
  LOGIND_SESSION,
  LOGIND_SERVICE,
  SESSION_PATH_PREFIX,
  SEAT_PROPERTIES,
  SESSION_PROPERTIES,
  fail,
  is_name,
  is_object,
  is_pid,
  is_path,
  is_uint,
  ok,
  manager_call,
  session_call,
  seat_path,
  session_path,
} from './logind-core.js'
import { resolve_fd_token } from './logind-device.js'

export {
  LOGIND_SERVICE,
  LOGIND_PATH,
  LOGIND_MANAGER,
  LOGIND_SEAT,
  LOGIND_SESSION,
  PROPERTIES_IFACE,
  SEAT_PATH_PREFIX,
  SESSION_PATH_PREFIX,
  SEAT_PROPERTIES,
  SESSION_PROPERTIES,
  PAUSE_TYPES,
  PAUSE_DEVICE,
  RESUME_DEVICE,
  seat_path,
  session_path,
} from './logind-core.js'
export {
  fd_token,
  resolve_fd_token,
  parse_pause_device,
  parse_resume_device,
  pause_decision,
  resume_decision,
  may_take_control,
  may_take_device,
  watch_device_signals,
} from './logind-device.js'

const the_error = (error) => error

export const list_seats_call = () => ok({ request: manager_call('ListSeats', '', []) })

export const get_seat_call = (id) => {
  if (!is_name(id)) return fail('seat id must be a non-empty string')
  return ok({ request: manager_call('GetSeat', 's', [id]) })
}

export const get_session_by_pid_call = (pid) => {
  if (!is_pid(pid)) return fail('pid must be a positive 32-bit integer')
  return ok({ request: manager_call('GetSessionByPID', 'u', [pid]) })
}

export const activate_session_call = (id) => {
  if (!is_name(id)) return fail('session id must be a non-empty string')
  return ok({ request: manager_call('ActivateSession', 's', [id]) })
}

export const terminate_session_call = (id) => {
  if (!is_name(id)) return fail('session id must be a non-empty string')
  return ok({ request: manager_call('TerminateSession', 's', [id]) })
}

export const take_control_call = (session, force = false) => {
  const path = session_path(session)
  if (path === null) return fail(`invalid session ${JSON.stringify(session)}`)
  if (typeof force !== 'boolean') return fail('TakeControl force must be a boolean')
  return ok({ request: session_call(path, 'TakeControl', 'b', [force]) })
}

export const release_control_call = (session) => {
  const path = session_path(session)
  if (path === null) return fail(`invalid session ${JSON.stringify(session)}`)
  return ok({ request: session_call(path, 'ReleaseControl', '', []) })
}

export const take_device_call = (session, major, minor) => {
  const path = session_path(session)
  if (path === null) return fail(`invalid session ${JSON.stringify(session)}`)
  if (!is_uint(major) || !is_uint(minor)) return fail('device major/minor must be non-negative integers')
  return ok({ request: session_call(path, 'TakeDevice', 'uu', [major, minor]) })
}

export const release_device_call = (session, major, minor) => {
  const path = session_path(session)
  if (path === null) return fail(`invalid session ${JSON.stringify(session)}`)
  if (!is_uint(major) || !is_uint(minor)) return fail('device major/minor must be non-negative integers')
  return ok({ request: session_call(path, 'ReleaseDevice', 'uu', [major, minor]) })
}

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
  if (!Array.isArray(reply) || reply.length < 1 || !Array.isArray(reply[0])) {
    return fail('ListSeats reply must hold a seat path array')
  }
  if (!reply[0].every(is_path)) return fail('ListSeats returned an invalid object path')
  return ok({ seats: [...reply[0]] })
}

const parse_path_reply = (reply, label) => {
  if (reply instanceof Error) return fail(reply.message)
  if (!Array.isArray(reply) || !is_path(reply[0])) return fail(`${label} reply must hold an object path`)
  return ok({ path: reply[0] })
}

export const parse_get_seat = (reply) => parse_path_reply(reply, 'GetSeat')

export const parse_get_session_by_pid = (reply) => parse_path_reply(reply, 'GetSessionByPID')

export const parse_void_reply = (reply, label = 'call') => {
  if (reply instanceof Error) return fail(reply.message)
  if (!Array.isArray(reply)) return fail(`${label} reply must be a body array`)
  return ok({})
}

const unwrap = (value) =>
  is_object(value) && typeof value.signature === 'string' && 'value' in value ? value.value : value

const prop_of = (props, name) => {
  if (props instanceof Map) return unwrap(props.get(name))
  if (is_object(props)) return unwrap(props[name])
  return undefined
}

const parse_pair = (value, label) => {
  if (!Array.isArray(value) || value.length !== 2) return fail(`${label} must be a pair`)
  const [id, path] = value
  if (typeof id !== 'string' || typeof path !== 'string') return fail(`${label} must hold strings`)
  if (id !== '' && !is_path(path)) return fail(`${label} path must be an object path`)
  return ok({ pair: id === '' ? null : { id, path } })
}

const parse_session_list = (value) => {
  if (value === undefined) return ok({ sessions: [] })
  if (!Array.isArray(value)) return fail('Sessions must be an array')
  const sessions = []
  for (const item of value) {
    const parsed = parse_pair(item, 'Sessions entry')
    if (!parsed.ok) return parsed
    if (parsed.pair !== null) sessions.push(parsed.pair)
  }
  return ok({ sessions })
}

export const parse_seat_properties = (props) => {
  const errors = []
  const id = prop_of(props, 'Id')
  if (typeof id !== 'string' || id.trim() === '') errors.push('Id must be a non-empty string')
  const active_raw = prop_of(props, 'ActiveSession')
  const active = active_raw === undefined ? ok({ pair: null }) : parse_pair(active_raw, 'ActiveSession')
  if (!active.ok) errors.push(...active.errors)
  const sessions = parse_session_list(prop_of(props, 'Sessions'))
  if (!sessions.ok) errors.push(...sessions.errors)
  const graphical = prop_of(props, 'CanGraphical')
  if (graphical !== undefined && typeof graphical !== 'boolean') errors.push('CanGraphical must be a boolean')
  const multi = prop_of(props, 'CanMultiSession')
  if (multi !== undefined && typeof multi !== 'boolean') errors.push('CanMultiSession must be a boolean')
  if (errors.length > 0) return fail(errors)
  return ok({
    seat: {
      id: id.trim(),
      activeSession: active.pair,
      sessions: sessions.sessions,
      canGraphical: graphical === true,
      canMultiSession: multi === true,
    },
  })
}

const parse_user = (value) => {
  if (!Array.isArray(value) || value.length !== 2) return fail('User must be a (uid, path) pair')
  const [uid, path] = value
  if (!is_uint(uid)) return fail('User uid must be a non-negative integer')
  if (!is_path(path)) return fail('User path must be an object path')
  return ok({ user: { uid, path } })
}

export const parse_session_properties = (props) => {
  const errors = []
  const seat_raw = prop_of(props, 'Seat')
  const seat = seat_raw === undefined ? ok({ pair: null }) : parse_pair(seat_raw, 'Seat')
  if (!seat.ok) errors.push(...seat.errors)
  const vt_raw = prop_of(props, 'VTNr')
  if (vt_raw !== undefined && !is_uint(vt_raw)) errors.push('VTNr must be an unsigned integer')
  const display_raw = prop_of(props, 'Display')
  if (display_raw !== undefined && typeof display_raw !== 'string') errors.push('Display must be a string')
  const active_raw = prop_of(props, 'Active')
  if (active_raw !== undefined && typeof active_raw !== 'boolean') errors.push('Active must be a boolean')
  const state_raw = prop_of(props, 'State')
  if (state_raw !== undefined && typeof state_raw !== 'string') errors.push('State must be a string')
  const user_raw = prop_of(props, 'User')
  const user = user_raw === undefined ? ok({ user: null }) : parse_user(user_raw)
  if (!user.ok) errors.push(...user.errors)
  const remote_raw = prop_of(props, 'Remote')
  if (remote_raw !== undefined && typeof remote_raw !== 'boolean') errors.push('Remote must be a boolean')
  if (errors.length > 0) return fail(errors)
  return ok({
    session: {
      seat: seat.pair,
      vt: typeof vt_raw === 'number' && vt_raw > 0 ? vt_raw : null,
      display: typeof display_raw === 'string' && display_raw !== '' ? display_raw : null,
      active: active_raw === true,
      state: typeof state_raw === 'string' ? state_raw : '',
      user: user.user,
      remote: remote_raw === true,
    },
  })
}

const send = (bus, request) => Promise.resolve().then(() => bus.call(request)).catch(the_error)

const call_built = async (bus, built, parse) => {
  if (!built.ok) return built
  return parse(await send(bus, built.request))
}

export const list_seats = (bus) => call_built(bus, list_seats_call(), parse_list_seats)

export const get_seat = (bus, id) => call_built(bus, get_seat_call(id), parse_get_seat)

export const get_session_by_pid = (bus, pid) =>
  call_built(bus, get_session_by_pid_call(pid), parse_get_session_by_pid)

export const activate_session = (bus, id) =>
  call_built(bus, activate_session_call(id), (reply) => parse_void_reply(reply, 'ActivateSession'))

export const terminate_session = (bus, id) =>
  call_built(bus, terminate_session_call(id), (reply) => parse_void_reply(reply, 'TerminateSession'))

export const take_control = (bus, session, force = false) =>
  call_built(bus, take_control_call(session, force), (reply) => parse_void_reply(reply, 'TakeControl'))

export const release_control = (bus, session) =>
  call_built(bus, release_control_call(session), (reply) => parse_void_reply(reply, 'ReleaseControl'))

export const release_device = (bus, session, major, minor) =>
  call_built(bus, release_device_call(session, major, minor), (reply) => parse_void_reply(reply, 'ReleaseDevice'))

const read_property = async (bus, options) => {
  if (typeof bus?.get_property !== 'function') return fail('bus has no get_property')
  const value = await Promise.resolve().then(() => bus.get_property(options)).catch(the_error)
  return value instanceof Error ? fail(value.message) : ok({ value })
}

const read_property_set = async (bus, names, make_options) => {
  const results = await Promise.all(names.map(async (name) => {
    const built = make_options(name)
    if (!built.ok) return { name, ...built }
    const read = await read_property(bus, built.options)
    return read.ok ? { name, ok: true, value: read.value } : { name, ...read }
  }))
  const errors = results
    .filter((result) => !result.ok)
    .map((result) => `${result.name}: ${result.errors[0]}`)
  if (errors.length > 0) return fail(errors)
  return ok({ properties: new Map(results.map((result) => [result.name, result.value])) })
}

const read_object_properties = async (bus, target, names, options_of, parse) => {
  const read = await read_property_set(bus, names, (name) => options_of(target, name))
  if (!read.ok) return read
  return parse(read.properties)
}

export const get_seat_property = async (bus, seat, name) => {
  const built = seat_property_options(seat, name)
  if (!built.ok) return built
  return read_property(bus, built.options)
}

export const get_session_property = async (bus, session, name) => {
  const built = session_property_options(session, name)
  if (!built.ok) return built
  return read_property(bus, built.options)
}

export const read_seat = async (bus, seat) => {
  const path = seat_path(seat)
  if (path === null) return fail(`invalid seat ${JSON.stringify(seat)}`)
  const read = await read_object_properties(bus, path, SEAT_PROPERTIES, seat_property_options, parse_seat_properties)
  if (!read.ok) return read
  return ok({ seat: { path, ...read.seat } })
}

export const read_session = async (bus, session) => {
  const path = session_path(session)
  if (path === null) return fail(`invalid session ${JSON.stringify(session)}`)
  const read = await read_object_properties(
    bus,
    path,
    SESSION_PROPERTIES,
    session_property_options,
    parse_session_properties,
  )
  if (!read.ok) return read
  const id = path.startsWith(SESSION_PATH_PREFIX) ? path.slice(SESSION_PATH_PREFIX.length) : path
  return ok({ session: { path, id, ...read.session } })
}

export const parse_take_device = (reply, fds = []) => {
  if (reply instanceof Error) return fail(reply.message)
  if (!Array.isArray(reply) || reply.length < 2) return fail('TakeDevice must return an fd index and paused flag')
  const [index, paused] = reply
  if (!is_uint(index)) return fail('TakeDevice fd index must be a non-negative integer')
  if (typeof paused !== 'boolean') return fail('TakeDevice paused flag must be a boolean')
  const resolved = resolve_fd_token({ index }, fds)
  if (!resolved.ok) return resolved
  return ok({ fd: resolved.fd, fdIndex: index, token: { index }, paused })
}

const send_fds = async (bus, request) => {
  if (typeof bus?.call_with_fds === 'function') {
    return Promise.resolve().then(() => bus.call_with_fds(request)).catch(the_error)
  }
  return send(bus, request)
}

export const take_device = async (bus, session, major, minor, options = {}) => {
  const built = take_device_call(session, major, minor)
  if (!built.ok) return built
  const reply = await send_fds(bus, built.request)
  const body = Array.isArray(reply) ? reply : reply?.body
  const fds = Array.isArray(reply) ? (options.fds ?? []) : (Array.isArray(reply?.fds) ? reply.fds : (options.fds ?? []))
  if (!Array.isArray(body)) return parse_take_device(reply, fds)
  const parsed = parse_take_device(body, fds)
  if (!parsed.ok) return parsed
  return ok({
    device: { major, minor },
    fd: parsed.fd,
    fdIndex: parsed.fdIndex,
    token: parsed.token,
    paused: parsed.paused,
  })
}
