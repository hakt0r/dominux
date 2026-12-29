import { env } from 'rt:io'
import { write_state } from '../../src/seat/state.js'
import { attempt, noop, the_error } from '../../src/async.js'
import { display_of } from './actions.js'
import { command_prefix } from './greeter.js'
import { create_live_state, fresh_login_cycle } from './graphical.js'
import { prepare_seat_dir, seat_descriptor } from './seat.js'
export const seat_state_record = (seat, state, extra = {}) => ({
  seat: seat.id,
  sessionId: seat.sessionId,
  display: seat.display,
  vt: seat.vt,
  vtMode: seat.vtMode,
  state,
  dmPid: extra.dmPid ?? null,
  serverPid: extra.serverPid ?? null,
  serverUid: extra.serverUid ?? null,
  cookieRoot: extra.cookieRoot ?? null,
  cookieUser: extra.cookieUser ?? null,
  displayFile: seat.displayFile ?? null,
  log: seat.log ?? null,
  lease: extra.lease ?? null,
})
export const write_seat_state = async (seat, state, extra = {}, io = {}) => {
  const record = seat_state_record(seat, state, extra)
  const writer = io.write_state ?? write_state
  return await attempt(() => writer(seat.stateFile, record, io.state_io ?? {})).catch(the_error)
}
export const worker_flags = (seat) => ({
  seat: seat.id,
  display: `:${seat.display}`,
  vt: seat.vt === null ? 'none' : String(seat.vt),
  vtMode: seat.vtMode,
  session: seat.profile,
  fresh: true,
})
const server_pid_of = (server) => (Number.isInteger(server?.pid) ? server.pid : null)
const mark_seat = (io, seat, name, extra) => io.write_state(seat, name, extra, io)
const stop_greeter = async (io, seat, live, greeter) => {
  await io.stop_server({ server: greeter, live })
  await mark_seat(io, seat, 'stopped', {})
}
const open_cookie = (io, seat) =>
  attempt(() => io.cookie({ display: seat.display, seat: seat.id, root: seat.authDir, stem: 'root' }))
const spawn_greeter = (io, { seat, state, live, cookie }) =>
  attempt(() => io.start_server({ display: seat.display, cookie, state, live, seat }))
const ask_action = (io, { prefix, seat, live, cookie, profile }) =>
  attempt(() => io.ask({ prefix, display: seat.display, cookie, live, seat, profile }))
const login_outcome = async ({ io, seat, state, profile, live, prefix, pid, action }) => {
  await mark_seat(io, seat, 'session', { dmPid: pid })
  return fresh_login_cycle({ io, seat, state, profile, live, prefix, action })
}
const handle_action = async ({ io, seat, state, profile, live, prefix, pid, greeter, action }) => {
  await stop_greeter(io, seat, live, greeter)
  if (action === null || action === undefined || action.action === 'unavailable') {
    return { result: new Error('the graphical greeter did not return an action') }
  }
  if (action.action !== 'login') {
    await io.systemctl([action.action])
    return { result: 0 }
  }
  const action_input = { io, seat, state, profile, live, prefix, pid, action }
  return { login: await login_outcome(action_input) }
}
const greeter_round = async (context) => {
  const { io, seat, state, live, flags, prefix, pid } = context
  const cookie = await open_cookie(io, seat)
  if (cookie instanceof Error) {
    await mark_seat(io, seat, 'failed', { dmPid: pid })
    return { result: new Error(cookie.message) }
  }
  await mark_seat(io, seat, 'greeter', { dmPid: pid, cookieRoot: cookie })
  const greeter = await spawn_greeter(io, { seat, state, live, cookie })
  if (live.stopped) {
    await stop_greeter(io, seat, live, greeter)
    return { result: 0 }
  }
  if (greeter instanceof Error) {
    await mark_seat(io, seat, 'failed', { dmPid: pid })
    return { result: new Error(greeter.message) }
  }
  await mark_seat(io, seat, 'greeter', { dmPid: pid, serverPid: server_pid_of(greeter), cookieRoot: cookie })
  const action = await ask_action(io, { prefix, seat, live, cookie, profile: context.profile })
  if (live.stopped) {
    await stop_greeter(io, seat, live, greeter)
    return { result: 0 }
  }
  const action_input = { io, seat, state, profile: context.profile, live, prefix, pid, greeter, action }
  return handle_action(action_input)
}
const fresh_worker_loop = async (context) => {
  const { io, seat, live } = context
  const pid = io.pid?.() ?? null
  while (!live.stopped) {
    const round = await greeter_round({ ...context, pid })
    if ('result' in round) return round.result
    if (round.login instanceof Error) {
      await mark_seat(io, seat, 'failed', { dmPid: pid })
      continue
    }
    if (live.stopped) {
      await mark_seat(io, seat, 'stopped', {})
      return 0
    }
    await mark_seat(io, seat, 'stopped', { dmPid: pid })
  }
  return 0
}
const DEFAULTS = Object.freeze({
  read_state: async () => ({}),
  mode: async () => 'graphical',
  cookie: null,
  login_cookies: null,
  cleanup_cookies: null,
  watch: () => noop,
  prepare_seat: ({ seat }) => prepare_seat_dir(seat),
  start_server: async () => new Error('no server'),
  stop_server: async () => {},
  ask: async () => ({ action: 'unavailable' }),
  account: async () => new Error('no account'),
  run_session: async () => ({ code: 0, signal: null }),
  systemctl: async () => {},
  tui: async () => 0,
  prefix: command_prefix,
})
const worker_defaults = (io = {}) => ({ ...DEFAULTS, ...io })
const live_context = (io) => {
  const live = create_live_state()
  return { live, unwatch: io.watch(live) }
}
const seat_for = (flags, state, display) =>
  seat_descriptor({
    flags: { ...flags, display: `:${display}` },
    state,
    env: { XDG_VTNR: env('XDG_VTNR') },
  })
const worker_context = (io) => ({
  ...io,
  write_state: (target, name, extra) => write_seat_state(target, name, extra, io),
  pid: io.pid ?? null,
})
const run_seat_worker = async ({ io, context, state, seat, live }) => {
  const prefix = await attempt(() => context.prefix())
  if (prefix instanceof Error) {
    console.error(`dominux: seat ${seat.id}: ${prefix.message}`)
    return 1
  }
  const loop = { io: context, seat, state, profile: seat.profile, live, prefix }
  const result = await fresh_worker_loop(loop)
  if (!(result instanceof Error)) return result
  console.error(`dominux: seat ${seat.id}: ${result.message}`)
  return 1
}
export const run_fresh_seat = async (flags = {}, overrides = {}) => {
  const io = worker_defaults(overrides)
  const state = await io.read_state(flags)
  if (flags.list === true) return io.tui(flags)
  const mode = await io.mode(flags, state)
  if (mode !== 'graphical') {
    if (mode === 'tui') return io.tui(flags)
    console.error('dominux: no graphical display or greeter is available; refusing to start the console picker')
    return 1
  }
  const display = display_of(flags, state)
  if (display === null) {
    console.error(`dominux: bad display: ${flags.display ?? state.display}`)
    return 1
  }
  const seat = seat_for(flags, state, display)
  await io.prepare_seat({ seat })
  const { live, unwatch } = live_context(io)
  const context = { flags, io, context: worker_context(io), state, seat, live }
  try {
    return await run_seat_worker(context)
  } finally {
    if (typeof unwatch === 'function') unwatch()
  }
}
