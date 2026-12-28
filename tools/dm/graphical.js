// graphical — the two-stage boot: the DM owns the X server, runs the graphical
// greeter, attaches the chosen session to that display, and returns to the
// greeter when the session ends.

import { env, readFile, readDir, remove } from 'rt:io'
import { Command } from 'rt:process'
import { onSignal, SIG } from 'rt:os'
import { effect } from 'rt:signals'
import { run_inherit } from '../cli/exec.js'
import { SHIM_NAME, SOURCE_SHARE, is_compiled, lib_dir, stat_of } from '../cli/layout.js'
import { server_command } from '../cli/session.js'
import { socket_of } from '../session/attach.js'
import { kill_quietly } from '../session/children.js'
import { DEFAULT_SESSION } from '../session/profile.js'
import { wait_for } from '../session/wait.js'
import { display_of, login_account, parse_action, select_mode } from './actions.js'
import { cookie_path, create_cookie, create_login_cookies, give_cookie, remove_login_cookies } from './cookie.js'
import { command_prefix, run as tui_greeter, session_environment } from './greeter.js'
import { read_state } from './manager.js'
import { seat_descriptor } from './seat.js'
import { find_user } from './users.js'
import { DEFAULT_CONFIG_PATH, load_config } from '../../src/seat/config.js'

const CARDS = '/dev/dri'
const PAM_SERVICE = 'dominux'
const SERVER_WAIT_MS = 15000
const SETTLE_MS = 2000

const the_error = (error) => error
const the_null = () => null
const as_empty = () => []
const as_true = () => true


const exists = async (path) => !((await stat_of(path)) instanceof Error)
const within = (promise, ms, fallback) => {
  let timer = null
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), ms) })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

const drm_available = async () => {
  const entries = await Promise.resolve().then(() => readDir(CARDS)).catch(as_empty)
  return Array.isArray(entries) && entries.some((entry) => /^card\d+$/.test(entry.name))
}

const greeter_available = async () => is_compiled() || await exists(`${SOURCE_SHARE}/tools/cli/greeter.js`)

const mode_for = async (flags, state) =>
  select_mode({ flags, state, drm: await drm_available(), greeter: flags.graphical === true || await greeter_available() })

const lock_pid = async (display) => {
  const text = await readFile(`/tmp/.X${display}-lock`, { encoding: 'utf8' }).catch(the_null)
  if (text === null) return null
  const pid = Number.parseInt(text.trim(), 10)
  return Number.isInteger(pid) && pid > 0 ? pid : null
}

const busy = async (display) => {
  const pid = await lock_pid(display)
  return pid !== null && await exists(`/proc/${pid}`)
}

const clear_stale = async (display) => {
  if (!await exists(socket_of(display)) || await busy(display)) return
  await remove(socket_of(display)).catch(the_error)
  await remove(`/tmp/.X${display}-lock`).catch(the_error)
}

const track = (live, child) => {
  if (live === undefined || live === null) return child
  live.children.add(child)
  child.status.then(() => live.children.delete(child), () => live.children.delete(child))
  return child
}

const watch = (live) => {
  const terminate = onSignal(SIG.SIGTERM)
  const interrupt = onSignal(SIG.SIGINT)
  const stop_effect = effect(() => {
    if (terminate.value === 0 && interrupt.value === 0) return
    live.stopped = true
    for (const child of live.children) kill_quietly(child)
  })
  return () => {
    stop_effect()
    terminate.dispose?.()
    interrupt.dispose?.()
  }
}

const server_options = (state, cookie, seat) => ({
  noauth: false,
  nested: false,
  headless: false,
  refresh: state.refresh ?? null,
  serverArgs: ['+noauth', '-auth', cookie, '-logfile', seat.log, ...(state.serverArgs ?? [])],
})

const server_env = (libraries, seat) => ({
  DOMINUX_DISPLAY: seat.displayFile,
  ...(libraries === null ? {} : { LD_LIBRARY_PATH: libraries, DOMINUX_SHIM: `${libraries}/${SHIM_NAME}` }),
})

const start_server = async ({ display, cookie, state, live, seat }) => {
  if (await busy(display)) return new Error(`dominux: :${display} is already in use`)
  await clear_stale(display)
  const argv = await server_command(display, server_options(state, cookie, seat)).catch(the_error)
  if (argv instanceof Error) return argv
  const libraries = await lib_dir()
  const child = await Promise.resolve().then(() => new Command(argv[0], {
    args: argv.slice(1),
    env: server_env(libraries, seat),
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
  }).spawn()).catch(the_error)
  if (child instanceof Error) return child
  track(live, child)
  if (await wait_for(socket_of(display), child, { timeout: SERVER_WAIT_MS })) return child
  await stop_server({ server: child })
  return new Error(`dominux: the server did not open ${socket_of(display)}`)
}

const stop_server = async ({ server }) => {
  if (typeof server?.status?.then !== 'function') return
  kill_quietly(server, 'SIGTERM')
  const settled = await within(server.status.then(as_true, as_true), SETTLE_MS, false)
  if (!settled) kill_quietly(server, 'SIGKILL')
}

const greeter_env = (display, cookie, seat) => ({
  DISPLAY: `:${display}`,
  XAUTHORITY: cookie,
  XDG_SEAT: seat.id,
  DOMINUX_VT_MODE: seat.vtMode,
  DOMINUX_DISPLAY: seat.displayFile,
  ...(seat.vt === null ? {} : { XDG_VTNR: String(seat.vt) }),
  DOMINUX_PAM_SERVICE: PAM_SERVICE,
})

const ask = async ({ prefix, display, cookie, live, seat }) => {
  const argv = [...prefix, 'greeter', '--display', `:${display}`, '--auth', cookie]
  const child = await Promise.resolve().then(() => new Command(argv[0], {
    args: argv.slice(1),
    env: greeter_env(display, cookie, seat),
    stdin: 'inherit',
    stdout: 'piped',
    stderr: 'inherit',
  }).spawn()).catch(the_error)
  if (child instanceof Error) return null
  track(live, child)
  const text = await child.stdout.text().catch(the_null)
  const status = await child.status.catch(the_error)
  if (text === null || status instanceof Error || status.success !== true) return null
  return parse_action(text)
}

const resolve_account = async (action) => {
  const text = await readFile('/etc/passwd', { encoding: 'utf8' }).catch(the_null)
  const listed = text === null ? null : find_user(text, action.user)
  const given = login_account(action)
  const uid = listed === null ? given.uid : listed.uid
  const gid = listed === null ? given.gid : listed.gid
  if (!Number.isInteger(uid) || !Number.isInteger(gid)) return new Error(`unknown account: ${action.user}`)
  return {
    name: action.user,
    uid,
    gid,
    home: listed?.home ?? `/home/${action.user}`,
    shell: listed?.shell ?? '/bin/sh',
  }
}

export const session_argv = (prefix, display, profile, user, seat = null) => [
  ...prefix, 'session', '--attach', `:${display}`, '--session', profile, '--user', user,
  ...(seat === null ? [] : ['--seat', seat.id]),
]

const run_session = async ({ prefix, display, cookie, profile, user, live, seat }) => {
  const argv = session_argv(prefix, display, profile, user.name, seat)
  const child = await Promise.resolve().then(() => new Command(argv[0], {
    args: argv.slice(1),
    uid: user.uid,
    gid: user.gid,
    env: { ...session_environment(user, display, cookie, seat), DOMINUX_DISPLAY: seat.displayFile },
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
  }).spawn()).catch(the_error)
  if (child instanceof Error) return child
  track(live, child)
  const status = await child.status.catch(the_error)
  return status instanceof Error ? status : { code: status.code, signal: status.signal }
}

const system_command = (action) =>
  action === 'console' ? ['isolate', 'multi-user.target'] : [action]

const loop = async ({ io, display, cookie, profile, live, seat }) => {
  const prefix = await io.prefix()
  while (!live.stopped) {
    const action = await io.ask({ prefix, display, cookie, live, seat })
    if (live.stopped) return 0
    if (action === null || action.action === 'unavailable') return null
    if (action.action !== 'login') return { systemctl: system_command(action.action) }
    const user = await io.account(action)
    if (user instanceof Error) {
      console.error(`dominux: ${user.message}`)
      continue
    }
    const given = await io.give({ path: cookie, uid: user.uid, gid: user.gid, seat: seat.id })
    if (given instanceof Error) {
      console.error(`dominux: ${given.message}`)
      continue
    }
    const result = await io.run_session({ prefix, display, cookie, profile, user, live, seat })
    if (live.stopped) return 0
    if (result instanceof Error) console.error(`dominux: session: ${result.message}`)
    else if (result.code !== 0) console.error(`dominux: session exited (${result.code ?? result.signal ?? 'unknown'})`)
  }
  return 0
}

const systemctl = (argv) => run_inherit(['systemctl', ...argv]).catch(the_error)

const DEFAULTS = Object.freeze({
  read_state,
  mode: mode_for,
  cookie: create_cookie,
  login_cookies: ({ seat, user }) => create_login_cookies({ display: seat.display, authDir: seat.authDir, uid: user.uid, gid: user.gid }),
  cleanup_cookies: ({ cookies }) => remove_login_cookies(cookies),
  watch,
  start_server,
  stop_server,
  loop,
  ask,
  account: resolve_account,
  give: give_cookie,
  run_session,
  systemctl,
  tui: (flags) => tui_greeter([], flags),
  prefix: command_prefix,
})

export const session_launch = ({ prefix, seat, profile, user, cookie }) => ({
  argv: session_argv(prefix, seat.display, profile, user.name, seat),
  env: { ...session_environment(user, seat.display, cookie, seat), DOMINUX_DISPLAY: seat.displayFile },
})

export const fresh_login_cycle = async ({ io, seat, state, profile, live, prefix, action }) => {
  const user = await io.account(action)
  if (user instanceof Error) return user
  const cookies = await io.login_cookies({ seat, user })
  if (cookies instanceof Error) return cookies
  const server = await io.start_server({ display: seat.display, cookie: cookies.root, state, live, seat })
  if (server instanceof Error) {
    await io.cleanup_cookies({ cookies })
    return server
  }
  const result = await io.run_session({ prefix, display: seat.display, cookie: cookies.user, profile, user, live, seat })
  await io.stop_server({ server, live })
  await io.cleanup_cookies({ cookies })
  return result
}

const graphical = async (io, flags, { display, cookie, state, profile, live, seat }) => {
  const server = await io.start_server({ display, cookie, state, live, seat })
  if (live.stopped) {
    await io.stop_server({ server, live })
    return 0
  }
  if (server instanceof Error) {
    console.error(server.message)
    return io.tui(flags)
  }
  const outcome = await io.loop({ io, display, cookie, profile, live, seat }).catch(the_error)
  await io.stop_server({ server, live })
  if (outcome instanceof Error) {
    console.error(`dominux: display manager: ${outcome.message}`)
    return 1
  }
  if (outcome === null) return io.tui(flags)
  if (typeof outcome === 'object') {
    await io.systemctl(outcome.systemctl)
    return 0
  }
  return outcome
}

const seat_config_of = async (io) => {
  const loader = io.read_seats ?? (() => load_config(DEFAULT_CONFIG_PATH))
  const loaded = await Promise.resolve().then(loader).catch(the_error)
  return loaded instanceof Error || !loaded?.ok ? null : loaded
}

const wants_coordinator = async (flags, io) => {
  if (flags.coordinator === true) return true
  if (flags.seat !== undefined || flags.fresh === true) return false
  const loaded = await seat_config_of(io)
  if (loaded === null) return false
  if (loaded.defaulted === false) return true
  const seats = Object.values(loaded.config.seats).filter((seat) => seat.dm !== false)
  return seats.length > 1 || seats.some((seat) => seat.cards.some((card) => card.shared === true))
}

export const run = async (flags = {}, overrides = {}) => {
  const io = { ...DEFAULTS, ...overrides }
  if (flags.fresh === true) {
    const worker = await import('./worker.js')
    return worker.run_fresh_seat(flags, io)
  }
  if (await wants_coordinator(flags, io)) {
    const coordinator = await import('./coordinator.js')
    const loaded = await seat_config_of(io)
    return coordinator.run_coordinator(flags, { ...io, ...(loaded === null ? {} : { loaded }) })
  }
  const state = await io.read_state(flags)
  if (flags.list === true) return io.tui(flags)
  if (await io.mode(flags, state) !== 'graphical') {
    if (flags.dryRun === true) {
      console.log('greeter:  tui (no graphical display or greeter)')
      return 0
    }
    return io.tui(flags)
  }
  const display = display_of(flags, state)
  if (display === null) {
    console.error(`dominux: bad display: ${flags.display ?? state.display}`)
    return io.tui(flags)
  }
  const seat = seat_descriptor({ flags: { ...flags, display }, state, env: { XDG_VTNR: env('XDG_VTNR') } })
  const profile = seat.profile || String(flags.session ?? state.session ?? DEFAULT_SESSION)
  if (flags.dryRun === true) {
    const planned = cookie_path(display, seat.authDir, { stem: 'root' })
    const argv = await server_command(display, server_options(state, planned, seat)).catch(the_error)
    console.log(`seat:     ${seat.id} (vt ${seat.vt ?? 'none'}, ${seat.vtMode})`)
    console.log(`display:  :${display}`)
    console.log(`server:   ${argv instanceof Error ? '(unavailable)' : argv.join(' ')}`)
    console.log(`greeter:  ${[...await io.prefix(), 'greeter', '--display', `:${display}`, '--auth', planned].join(' ')}`)
    console.log(`session:  ${[...await io.prefix(), 'session', '--attach', `:${display}`, '--session', profile, '--seat', seat.id].join(' ')}`)
    return 0
  }
  const cookie = await io.cookie({ display, seat: seat.id, root: seat.authDir, stem: 'root' })
  if (cookie instanceof Error) {
    console.error(`dominux: ${cookie.message}`)
    return io.tui(flags)
  }
  const live = { stopped: false, children: new Set() }
  const unwatch = io.watch(live)
  try {
    return await graphical(io, flags, { display, cookie, state, profile, live, seat })
  } finally {
    if (typeof unwatch === 'function') unwatch()
  }
}
