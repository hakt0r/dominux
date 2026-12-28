import {
  LOGIND_SESSION,
  PAUSE_DEVICE,
  PAUSE_TYPES,
  RESUME_DEVICE,
  SEAT_PATH_PREFIX,
  SESSION_PATH_PREFIX,
  fail,
  is_object,
  is_path,
  is_uint,
  ok,
  session_path,
} from './logind-core.js'

export const fd_token = (index) => {
  if (!is_uint(index)) return fail('fd token index must be a non-negative integer')
  return ok({ token: { index } })
}

export const resolve_fd_token = (token, fds = []) => {
  const index = is_object(token) ? token.index : token
  if (!is_uint(index)) return fail('fd token must carry a non-negative index')
  if (!Array.isArray(fds)) return fail('fds must be an array')
  if (index >= fds.length) return fail(`fd token index ${index} is not in the received descriptors`)
  if (!is_uint(fds[index])) return fail(`fd at index ${index} is not a descriptor`)
  return ok({ fd: fds[index], index })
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
  if (!resolved.ok) return resolved
  return ok({ resume: { major, minor, fd: resolved.fd, fdIndex: index, token: { index } } })
}

export const pause_decision = (pause) => {
  if (!is_object(pause)) return fail('pause must be an object')
  if (!is_uint(pause.major) || !is_uint(pause.minor)) return fail('pause major/minor must be non-negative integers')
  if (!PAUSE_TYPES.includes(pause.type)) return fail(`unknown pause type ${JSON.stringify(pause.type)}`)
  if (pause.type === 'gone') return ok({ action: 'close', release: false, close: true, wait: false })
  if (pause.type === 'force') return ok({ action: 'release', release: true, close: false, wait: false })
  return ok({ action: 'release', release: true, close: false, wait: true })
}

export const resume_decision = (resume) => {
  if (!is_object(resume)) return fail('resume must be an object')
  if (!is_uint(resume.major) || !is_uint(resume.minor)) return fail('resume major/minor must be non-negative integers')
  if (!is_uint(resume.fd)) return fail('resume needs a received fd')
  return ok({ action: 'resume', fd: resume.fd, resumed: true })
}

const seat_id_of = (value) => {
  if (typeof value === 'string') return value.trim()
  if (!is_object(value)) return ''
  if (typeof value.id === 'string') return value.id.trim()
  if (is_path(value.path) && value.path.startsWith(SEAT_PATH_PREFIX)) return value.path.slice(SEAT_PATH_PREFIX.length)
  return ''
}

const session_id_of = (value) => {
  if (typeof value === 'string') return value.trim()
  if (!is_object(value)) return ''
  if (typeof value.id === 'string') return value.id.trim()
  if (is_path(value.path) && value.path.startsWith(SESSION_PATH_PREFIX)) {
    return value.path.slice(SESSION_PATH_PREFIX.length)
  }
  return ''
}

const session_identity = (session) => ({ id: session_id_of(session) })

const session_is_active = (session, seat) => {
  if (is_object(seat) && seat.activeSession !== undefined) {
    return session_id_of(seat.activeSession) === session_id_of(session)
  }
  return session.active === true
}

export const may_take_control = (session, options = {}) => {
  if (!is_object(session)) return fail('no session')
  const identity = session_identity(session)
  if (identity.id === '') return fail('session has no id')
  if (session.remote === true) return fail('remote session cannot take local devices')
  const session_seat = seat_id_of(session.seat)
  if (session_seat === '') return fail('session is not attached to a seat')
  if (options.seat !== undefined && options.seat !== null) {
    const wanted = seat_id_of(options.seat)
    if (wanted !== '' && wanted !== session_seat) return fail('session is not on this seat')
  }
  if (!session_is_active(session, options.seat)) return fail('session is not active')
  const controller = options.controller === undefined || options.controller === null
    ? null
    : session_id_of(options.controller)
  if (controller !== null && controller !== identity.id && options.force !== true) {
    return fail('session is already controlled by another session')
  }
  return ok({})
}

export const may_take_device = (session, options = {}) => {
  if (!is_uint(options.major) || !is_uint(options.minor)) {
    return fail('device major/minor must be non-negative integers')
  }
  if (!is_object(session)) return fail('no session')
  const identity = session_identity(session)
  const controller = options.controller === undefined || options.controller === null
    ? identity.id
    : session_id_of(options.controller)
  const allowed = may_take_control(session, { seat: options.seat, controller, force: false })
  if (!allowed.ok) return allowed
  if (options.deviceSeat !== undefined && options.deviceSeat !== null) {
    if (seat_id_of(options.deviceSeat) !== seat_id_of(session.seat)) {
      return fail('device does not belong to session seat')
    }
  }
  return ok({})
}

const signal_body = (message) => (Array.isArray(message) ? message : message?.body)
const signal_fds = (message) => (is_object(message) && Array.isArray(message.fds) ? message.fds : [])

const deliver_pause = (handlers, message) => {
  const parsed = parse_pause_device(signal_body(message))
  if (!parsed.ok) return typeof handlers.on_error === 'function' ? handlers.on_error(parsed) : undefined
  if (typeof handlers.on_pause === 'function') return handlers.on_pause(parsed.pause, message)
  return undefined
}

const deliver_resume = (handlers, message) => {
  const parsed = parse_resume_device(signal_body(message), signal_fds(message))
  if (!parsed.ok) return typeof handlers.on_error === 'function' ? handlers.on_error(parsed) : undefined
  if (typeof handlers.on_resume === 'function') return handlers.on_resume(parsed.resume, message)
  return undefined
}

export const watch_device_signals = (bus, session, handlers = {}) => {
  if (typeof bus?.on !== 'function') return fail('bus has no on')
  const path = session_path(session)
  if (path === null) return fail(`invalid session ${JSON.stringify(session)}`)
  const off_pause = bus.on(
    { type: 'signal', path, interface: LOGIND_SESSION, member: PAUSE_DEVICE },
    (message) => deliver_pause(handlers, message),
  )
  const off_resume = bus.on(
    { type: 'signal', path, interface: LOGIND_SESSION, member: RESUME_DEVICE },
    (message) => deliver_resume(handlers, message),
  )
  const close = () => {
    if (typeof off_pause === 'function') off_pause()
    if (typeof off_resume === 'function') off_resume()
  }
  return ok({ close })
}
