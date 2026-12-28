// logind-bus — the real src/dbus login1 client (UNIX_FD negotiated) and the
// adapter that turns Seat/Session methods and Pause/ResumeDevice signals into
// the device lifecycle the input backend consumes.

import { env } from 'rt:io'
import { connect } from '../dbus/bus.js'
import {
  SESSION_PATH_PREFIX,
  activate_session,
  get_session_by_pid,
  list_seats,
  may_take_control,
  pause_decision,
  read_seat,
  read_session,
  release_control,
  release_device,
  resume_decision,
  take_control,
  take_device,
  terminate_session,
  watch_device_signals,
} from './logind.js'

export const SYSTEM_BUS_ADDRESS = 'unix:path=/run/dbus/system_bus_socket'
export const LOGIND_TIMEOUT_MS = 2000

const the_error = (error) => error
const noop = () => {}
const is_session = (value) => typeof value === 'string' && value.trim() !== ''

const session_id_of = (path) => {
  const text = String(path ?? '')
  return text.startsWith(SESSION_PATH_PREFIX) ? text.slice(SESSION_PATH_PREFIX.length) : text
}

const settle_control = async (controller, session) => {
  if (typeof controller?.release_control !== 'function') return null
  await Promise.resolve().then(() => controller.release_control(session)).catch(noop)
  return null
}

const close_bus = async (controller) => {
  if (typeof controller?.close === 'function') await Promise.resolve().then(() => controller.close()).catch(noop)
  return null
}

export const create_logind_client = (bus, options = {}) => {
  const release_on_pause = options.release_on_pause !== false
  const watch = (session, handlers = {}) => {
    const wrapped = {
      on_pause: (pause) => {
        const decision = pause_decision(pause)
        if (!decision.ok) {
          if (typeof handlers.on_error === 'function') handlers.on_error(decision)
          return decision
        }
        const result = typeof handlers.on_pause === 'function' ? handlers.on_pause(pause, decision) : undefined
        if (release_on_pause && decision.release === true) {
          const release = () => release_device(bus, session, pause.major, pause.minor)
          if (result && typeof result.then === 'function') result.then(release, noop)
          else release().catch(noop)
        }
        return result
      },
      on_resume: (resume) => {
        const decision = resume_decision(resume)
        if (!decision.ok) {
          if (typeof handlers.on_error === 'function') handlers.on_error(decision)
          return decision
        }
        return typeof handlers.on_resume === 'function' ? handlers.on_resume(resume, decision) : undefined
      },
      on_error: handlers.on_error,
    }
    return watch_device_signals(bus, session, wrapped)
  }
  return {
    bus,
    list_seats: () => list_seats(bus),
    read_seat: (seat) => read_seat(bus, seat),
    get_session_by_pid: (pid) => get_session_by_pid(bus, pid),
    read_session: (session) => read_session(bus, session),
    activate_session: (id) => activate_session(bus, id),
    terminate_session: (id) => terminate_session(bus, id),
    take_control: (session, force = false) => take_control(bus, session, force),
    release_control: (session) => release_control(bus, session),
    take_device: (session, major, minor) => take_device(bus, session, major, minor),
    release_device: (session, major, minor) => release_device(bus, session, major, minor),
    watch,
    pump: (pump_options) => (typeof bus.pump === 'function' ? bus.pump(pump_options) : Promise.resolve(0)),
    close: () => (typeof bus.close === 'function' ? bus.close() : Promise.resolve()),
  }
}

export const connect_logind = async (options = {}) => {
  const connector = options.connect ?? connect
  const address = options.address ?? env('DBUS_SYSTEM_BUS_ADDRESS') ?? SYSTEM_BUS_ADDRESS
  const bus = await Promise.resolve()
    .then(() => connector({
      address,
      unix_fd: true,
      uid: options.uid,
      timeout: options.timeout ?? LOGIND_TIMEOUT_MS,
      auth_timeout: options.auth_timeout ?? LOGIND_TIMEOUT_MS,
    }))
    .catch(the_error)
  if (bus instanceof Error) return bus
  if (bus === null || bus === undefined) return new Error('logind: no D-Bus connection')
  return create_logind_client(bus, options)
}

const resolve_session_ref = async (controller, options) => {
  if (is_session(options.session)) return { ok: true, ref: options.session }
  if (Number.isInteger(options.pid) && options.pid > 0) {
    const found = await controller.get_session_by_pid(options.pid)
    if (!found?.ok) return { ok: false, errors: found?.errors ?? ['cannot resolve session'] }
    return { ok: true, ref: found.path }
  }
  return { ok: false, errors: ['no logind session id or pid'] }
}

export const open_logind_session = async (options = {}) => {
  const owns_bus = options.controller === undefined || options.controller === null
  const controller = options.controller ?? await connect_logind(options)
  if (controller instanceof Error) return { ok: false, errors: [controller.message] }
  const resolved = await resolve_session_ref(controller, options)
  if (!resolved.ok) {
    if (owns_bus) await close_bus(controller)
    return resolved
  }
  const read = await controller.read_session(resolved.ref)
  if (!read?.ok) {
    if (owns_bus) await close_bus(controller)
    return { ok: false, errors: read?.errors ?? ['cannot read session'] }
  }
  const session = read.session
  const allowed = may_take_control(session, {
    seat: options.seat ?? null,
    controller: options.controller_id ?? null,
    force: options.force === true,
  })
  if (!allowed.ok) {
    if (owns_bus) await close_bus(controller)
    return allowed
  }
  const controlled = await controller.take_control(session, options.force === true)
  if (!controlled?.ok) {
    if (owns_bus) await close_bus(controller)
    return controlled ?? { ok: false, errors: ['TakeControl failed'] }
  }
  const id = session.id ?? session_id_of(session.path)
  return {
    ok: true,
    controller,
    sessionId: id,
    session,
    seat: session.seat,
    close: async () => {
      await settle_control(controller, session)
      if (owns_bus) await close_bus(controller)
    },
  }
}

export const create_logind_input = (controller, session, options = {}) => {
  let watched = null
  const adapter = {
    take_device: async ({ devnum } = {}) => {
      if (!devnum || !Number.isInteger(devnum.major) || !Number.isInteger(devnum.minor)) {
        return { ok: false, errors: ['device devnum is unknown'] }
      }
      const taken = await controller.take_device(session, devnum.major, devnum.minor)
      if (!taken?.ok) return { ok: false, errors: taken?.errors ?? ['TakeDevice failed'] }
      return { ok: true, fd: taken.fd, paused: taken.paused === true }
    },
    release_device: async ({ devnum } = {}) => {
      if (!devnum) return { ok: false, errors: ['device devnum is unknown'] }
      return controller.release_device(session, devnum.major, devnum.minor)
    },
    watch: (handlers = {}) => {
      const result = controller.watch(session, handlers)
      if (result?.ok) watched = result
      return result
    },
    tick: () => controller.pump({ timeout: 0 }),
    close: async () => {
      if (watched !== null && typeof watched.close === 'function') watched.close()
      watched = null
      if (typeof options.on_close === 'function') await Promise.resolve().then(options.on_close).catch(noop)
      return null
    },
  }
  return adapter
}

export const open_logind_input = async (config = {}, state = null, options = {}) => {
  if (options.disabled === true || env('DOMINUX_DISABLE_LOGIND') === '1') return null
  const session = options.session ?? env('XDG_SESSION_ID')
  const pid = options.pid ?? Number.parseInt(env('DOMINUX_LOGIND_PID') ?? '', 10)
  const has_pid = Number.isInteger(pid) && pid > 0
  if (!is_session(session) && !has_pid) return null
  const opened = await open_logind_session({
    ...options,
    session: is_session(session) ? session : null,
    pid: has_pid ? pid : null,
    seat: options.seat ?? config.seat ?? env('DOMINUX_SEAT'),
  }).catch(the_error)
  if (opened instanceof Error || !opened?.ok) return null
  return {
    ...create_logind_input(opened.controller, opened.session, {
      on_close: () => opened.close(),
    }),
    sessionId: opened.sessionId,
  }
}
