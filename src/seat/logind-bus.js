import { env } from 'rt:io'
import { connect } from '../dbus/bus.js'
import {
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
  SESSION_PATH_PREFIX,
  take_control,
  take_device,
  terminate_session,
  watch_device_signals,
} from './logind.js'
import { noop, the_error } from '../async.js'
export const SYSTEM_BUS_ADDRESS = 'unix:path=/run/dbus/system_bus_socket'
const LOGIND_TIMEOUT_MS = 2000,
  is_session = (value) => typeof value === 'string' && value.trim() !== ''
const settle = (fn) => Promise.resolve().then(fn).catch(noop)
const close_bus = async (controller) => {
  if (typeof controller?.close === 'function') await settle(() => controller.close())
  return null
}
const session_id_of = (path) => {
  const text = String(path ?? '')
  return text.startsWith(SESSION_PATH_PREFIX) ? text.slice(SESSION_PATH_PREFIX.length) : text
}
export const create_logind_client = (bus, options = {}) => {
  const release_on_pause = options.release_on_pause !== false
  const watch = (session, handlers = {}) => {
    const guard = (decision, name) => {
      if (!decision.ok && typeof handlers.on_error === 'function') handlers.on_error(decision)
      return decision
    }
    const wrapped = {
      on_pause: (pause) => {
        const decision = pause_decision(pause)
        if (!decision.ok) return guard(decision)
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
        if (!decision.ok) return guard(decision)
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
  const connector = options.connect ?? connect,
    address = options.address ?? env('DBUS_SYSTEM_BUS_ADDRESS') ?? SYSTEM_BUS_ADDRESS
  const bus = await settle(() =>
    connector({
      address,
      unix_fd: true,
      uid: options.uid,
      timeout: options.timeout ?? LOGIND_TIMEOUT_MS,
      auth_timeout: options.auth_timeout ?? LOGIND_TIMEOUT_MS,
    })
  )
  if (bus instanceof Error) return bus
  if (bus === null || bus === undefined) return new Error('logind: no D-Bus connection')
  return create_logind_client(bus, options)
}
const resolve_session_ref = async (controller, options) => {
  if (is_session(options.session)) return { ok: true, ref: options.session }
  if (Number.isInteger(options.pid) && options.pid > 0) {
    const found = await controller.get_session_by_pid(options.pid)
    return found?.ok
      ? { ok: true, ref: found.path }
      : { ok: false, errors: found?.errors ?? ['cannot resolve session'] }
  }
  return { ok: false, errors: ['no logind session id or pid'] }
}
export const open_logind_session = async (options = {}) => {
  const owns_bus = options.controller === undefined || options.controller === null,
    controller = options.controller ?? await connect_logind(options)
  if (controller instanceof Error) return { ok: false, errors: [controller.message] }
  const fail_and_close = async (result) => {
    if (owns_bus) await close_bus(controller)
    return result
  }
  const resolved = await resolve_session_ref(controller, options)
  if (!resolved.ok) return fail_and_close(resolved)
  const read = await controller.read_session(resolved.ref)
  if (!read?.ok) return fail_and_close({ ok: false, errors: read?.errors ?? ['cannot read session'] })
  const session = read.session
  const allowed = may_take_control(session, {
    seat: options.seat ?? null,
    controller: options.controller_id ?? null,
    force: options.force === true,
  })
  if (!allowed.ok) return fail_and_close(allowed)
  const controlled = await controller.take_control(session, options.force === true)
  if (!controlled?.ok) return fail_and_close(controlled ?? { ok: false, errors: ['TakeControl failed'] })
  return {
    ok: true,
    controller,
    sessionId: session.id ?? session_id_of(session.path),
    session,
    seat: session.seat,
    close: async () => {
      if (typeof controller.release_control === 'function') await settle(() => controller.release_control(session))
      if (owns_bus) await close_bus(controller)
    },
  }
}
export const create_logind_input = (controller, session, options = {}) => {
  let watched = null
  return {
    take_device: async ({ devnum } = {}) => {
      if (!devnum || !Number.isInteger(devnum.major) || !Number.isInteger(devnum.minor)) {
        return { ok: false, errors: ['device devnum is unknown'] }
      }
      const taken = await controller.take_device(session, devnum.major, devnum.minor)
      return taken?.ok
        ? { ok: true, fd: taken.fd, paused: taken.paused === true }
        : { ok: false, errors: taken?.errors ?? ['TakeDevice failed'] }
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
      if (typeof options.on_close === 'function') await settle(options.on_close)
      return null
    },
  }
}
export const open_logind_input = async (config = {}, state = null, options = {}) => {
  if (options.disabled === true || env('DOMINUX_DISABLE_LOGIND') === '1') return null
  const session = options.session ?? env('XDG_SESSION_ID'),
    pid = options.pid ?? Number.parseInt(env('DOMINUX_LOGIND_PID') ?? '', 10)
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
    ...create_logind_input(opened.controller, opened.session, { on_close: () => opened.close() }),
    sessionId: opened.sessionId,
  }
}
