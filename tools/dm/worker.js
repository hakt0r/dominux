// worker — the per-seat DM lifecycle: parameterized display/VT/auth/log paths,
// fresh cookies and a fresh server for every login, and the per-seat runtime
// state record /run/dominux/seats/<seat>.json.

import { env } from 'rt:io'
import { write_state } from '../../src/seat/state.js'
import { display_of } from './actions.js'
import { command_prefix, session_environment } from './greeter.js'
import { fresh_login_cycle } from './graphical.js'
import { seat_descriptor } from './seat.js'

const the_error = (error) => error
const noop = () => {}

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
  const result = await Promise.resolve()
    .then(() => writer(seat.stateFile, record, io.state_io ?? {}))
    .catch(the_error)
  return result instanceof Error ? result : result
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

const fresh_worker_loop = async ({ io, seat, state, profile, live, flags, prefix }) => {
  while (!live.stopped) {
    const cookie = await Promise.resolve().then(() => io.cookie({
      display: seat.display,
      seat: seat.id,
      root: seat.authDir,
      stem: 'root',
    })).catch(the_error)
    if (cookie instanceof Error) {
      await io.write_state(seat, 'failed', { dmPid: io.pid?.() ?? null }, io)
      return new Error(cookie.message)
    }
    await io.write_state(seat, 'greeter', { dmPid: io.pid?.() ?? null, cookieRoot: cookie }, io)
    const greeter = await Promise.resolve().then(() => io.start_server({
      display: seat.display,
      cookie,
      state,
      live,
      seat,
    })).catch(the_error)
    if (live.stopped) {
      await io.stop_server({ server: greeter, live })
      await io.write_state(seat, 'stopped', {}, io)
      return 0
    }
    if (greeter instanceof Error) {
      await io.write_state(seat, 'failed', { dmPid: io.pid?.() ?? null }, io)
      return io.tui(flags)
    }
    await io.write_state(seat, 'greeter', {
      dmPid: io.pid?.() ?? null,
      serverPid: server_pid_of(greeter),
      cookieRoot: cookie,
    }, io)
    const action = await Promise.resolve().then(() => io.ask({ prefix, display: seat.display, cookie, live, seat })).catch(the_error)
    if (live.stopped) {
      await io.stop_server({ server: greeter, live })
      await io.write_state(seat, 'stopped', {}, io)
      return 0
    }
    if (action === null || action === undefined || action.action === 'unavailable') {
      await io.stop_server({ server: greeter, live })
      await io.write_state(seat, 'stopped', {}, io)
      return io.tui(flags)
    }
    if (action.action !== 'login') {
      await io.stop_server({ server: greeter, live })
      await io.write_state(seat, 'stopped', {}, io)
      const argv = action.action === 'console' ? ['isolate', 'multi-user.target'] : [action.action]
      await io.systemctl(argv)
      return 0
    }
    await io.stop_server({ server: greeter, live })
    await io.write_state(seat, 'session', { dmPid: io.pid?.() ?? null }, io)
    const result = await fresh_login_cycle({ io, seat, state, profile, live, prefix, action })
    if (live.stopped) {
      await io.write_state(seat, 'stopped', {}, io)
      return 0
    }
    if (result instanceof Error) {
      await io.write_state(seat, 'failed', { dmPid: io.pid?.() ?? null }, io)
      continue
    }
    await io.write_state(seat, 'stopped', { dmPid: io.pid?.() ?? null }, io)
  }
  return 0
}

const worker_defaults = (io = {}) => ({
  read_state: async () => ({}),
  mode: async () => 'graphical',
  cookie: null,
  login_cookies: null,
  cleanup_cookies: null,
  watch: () => noop,
  start_server: async () => new Error('no server'),
  stop_server: async () => {},
  ask: async () => ({ action: 'unavailable' }),
  account: async () => new Error('no account'),
  run_session: async () => ({ code: 0, signal: null }),
  systemctl: async () => {},
  tui: async () => 0,
  prefix: command_prefix,
  ...io,
})

export const run_fresh_seat = async (flags = {}, overrides = {}) => {
  const io = worker_defaults(overrides)
  const state = await io.read_state(flags)
  if (flags.list === true) return io.tui(flags)
  if (await io.mode(flags, state) !== 'graphical') return io.tui(flags)
  const display = display_of(flags, state)
  if (display === null) {
    console.error(`dominux: bad display: ${flags.display ?? state.display}`)
    return io.tui(flags)
  }
  const seat = seat_descriptor({
    flags: { ...flags, display: `:${display}` },
    state,
    env: { XDG_VTNR: env('XDG_VTNR') },
  })
  const profile = seat.profile
  const live = { stopped: false, children: new Set() }
  const unwatch = io.watch(live)
  const write = async (target, name, extra) => write_seat_state(target, name, extra, io)
  const context = {
    ...io,
    write_state: write,
    pid: io.pid ?? null,
  }
  try {
    const prefix = await Promise.resolve().then(() => io.prefix()).catch(the_error)
    if (prefix instanceof Error) return io.tui(flags)
    const result = await fresh_worker_loop({ io: context, seat, state, profile, live, flags, prefix })
    if (result instanceof Error) {
      console.error(`dominux: seat ${seat.id}: ${result.message}`)
      return 1
    }
    return result
  } finally {
    if (typeof unwatch === 'function') unwatch()
  }
}

export const session_env_for = (user, display, authority, seat) => session_environment(user, display, authority, seat)
