import { env, readDir, readFile, remove } from 'rt:io'
import { Command } from 'rt:process'
import { onSignal, SIG } from 'rt:os'
import { effect } from 'rt:signals'
import { run_inherit } from '../cli/exec.js'
import { is_compiled, lib_dir, SHIM_NAME, SOURCE_SHARE, stat_of } from '../cli/layout.js'
import { server_command } from '../session/server.js'
import { socket_of } from '../session/attach.js'
import { kill_quietly } from '../session/children.js'
import { DEFAULT_SESSION } from '../session/profile.js'
import { wait_for } from '../session/wait.js'
import { as_empty_array, as_true, attempt, the_error, the_null } from '../../src/async.js'
import { display_of, login_account, login_profile, parse_action, select_mode } from './actions.js'
import { cookie_path, create_cookie, create_login_cookies, give_cookie, remove_login_cookies } from './cookie.js'
import { command_prefix, run as tui_greeter, session_environment } from './greeter.js'
import { KEYRING_SECRET_ENV, secret_path } from '../session/keyring.js'
import { read_state } from './manager.js'
import { clear_display_file, prepare_seat_dir, seat_descriptor } from './seat.js'
import { find_user } from './users.js'
import { DEFAULT_CONFIG_PATH, load_config } from '../../src/seat/config.js'
const CARDS = '/dev/dri'
const PAM_SERVICE = 'dominux'
const SERVER_WAIT_MS = 15000
const SETTLE_MS = 2000
const STOP_SETTLE_MS = 500
const exists = async (path) => !((await stat_of(path)) instanceof Error)
const within = (promise, ms, fallback) => {
  const { promise: timeout, resolve } = Promise.withResolvers()
  const timer = setTimeout(() => resolve(fallback), ms)
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}
const drm_available = async () => {
  const entries = await Promise.resolve().then(() => readDir(CARDS)).catch(as_empty_array)
  return Array.isArray(entries) && entries.some((entry) => /^card\d+$/.test(entry.name))
}
const greeter_available = async () => is_compiled() || await exists(`${SOURCE_SHARE}/tools/cli/greeter.js`)
const mode_for = async (flags, state) =>
  select_mode({
    flags,
    state,
    drm: await drm_available(),
    greeter: flags.graphical === true || await greeter_available(),
  })
const lock_pid = async (display) => {
  const text = await readFile(`/tmp/.X${display}-lock`, { encoding: 'utf8' }).catch(the_null)
  const pid = text === null ? NaN : Number.parseInt(text.trim(), 10)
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
const drop_child = (live, child) => () => live.children.delete(child)
const track = (live, child) => {
  if (live === undefined || live === null) return child
  live.children.add(child)
  child.status.then(drop_child(live, child), drop_child(live, child))
  return child
}
export const STOPPED = Symbol('stopped')
export const create_live_state = () => {
  const stop = Promise.withResolvers()
  return { stopped: false, children: new Set(), stop }
}
export const stop_live = (live) => {
  if (live === null || live === undefined || live.stopped === true) return
  live.stopped = true
  live.stop?.resolve?.(STOPPED)
  for (const child of live.children ?? []) kill_quietly(child)
}
const race_stop = (promise, live) => {
  if (live?.stop?.promise === undefined) return promise
  if (live.stopped === true) return Promise.resolve(STOPPED)
  return Promise.race([promise, live.stop.promise])
}
const watch = (live) => {
  const terminate = onSignal(SIG.SIGTERM)
  const interrupt = onSignal(SIG.SIGINT)
  const stop_effect = effect(() => {
    if (terminate.value === 0 && interrupt.value === 0) return
    stop_live(live)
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
const spawn_server = (argv, libraries, seat) =>
  attempt(() =>
    new Command(argv[0], {
      args: argv.slice(1),
      env: server_env(libraries, seat),
      stdin: 'inherit',
      stdout: 'inherit',
      stderr: 'inherit',
    }).spawn()
  )
const wait_for_server = async (display, child) => {
  if (await wait_for(socket_of(display), child, { timeout: SERVER_WAIT_MS })) return child
  await stop_server({ server: child })
  return new Error(`dominux: the server did not open ${socket_of(display)}`)
}
const start_server = async ({ display, cookie, state, live, seat }) => {
  if (await busy(display)) return new Error(`dominux: :${display} is already in use`)
  await clear_stale(display)
  const argv = await server_command(display, server_options(state, cookie, seat)).catch(the_error)
  if (argv instanceof Error) return argv
  const child = await spawn_server(argv, await lib_dir(), seat)
  if (child instanceof Error) return child
  track(live, child)
  return wait_for_server(display, child)
}
const stop_server = async ({ server, live = null }) => {
  if (typeof server?.status?.then !== 'function') return
  kill_quietly(server, 'SIGTERM')
  const grace = live?.stopped === true ? STOP_SETTLE_MS : SETTLE_MS
  if (!await within(server.status.then(as_true, as_true), grace, false)) kill_quietly(server, 'SIGKILL')
}
const keyring_env = (seat) => {
  const path = secret_path(seat?.seatDir)
  return path === '' ? {} : { [KEYRING_SECRET_ENV]: path }
}
const clear_secret = (seat) => {
  const path = secret_path(seat?.seatDir)
  return path === '' ? Promise.resolve(null) : remove(path).catch(the_error)
}
const session_child_env = (user, display, cookie, seat, profile) => ({
  ...session_environment(user, display, cookie, seat, profile),
  DOMINUX_DISPLAY: seat.displayFile,
  ...keyring_env(seat),
})
const greeter_env = (display, cookie, seat) => ({
  DISPLAY: `:${display}`,
  XAUTHORITY: cookie,
  XDG_SEAT: seat.id,
  DOMINUX_VT_MODE: seat.vtMode,
  DOMINUX_DISPLAY: seat.displayFile,
  ...(seat.vt === null ? {} : { XDG_VTNR: String(seat.vt) }),
  DOMINUX_PAM_SERVICE: PAM_SERVICE,
  ...keyring_env(seat),
})
const spawn_ask = (argv, child_env) =>
  attempt(() =>
    new Command(argv[0], {
      args: argv.slice(1),
      env: child_env,
      stdin: 'inherit',
      stdout: 'piped',
      stderr: 'inherit',
    }).spawn()
  )
const ask_output = async (child) => {
  const text = await child.stdout.text().catch(the_null)
  const status = await child.status.catch(the_error)
  return text === null || status instanceof Error || status.success !== true ? null : parse_action(text)
}
const ask = async ({ prefix, display, cookie, live, seat, profile = null }) => {
  const argv = [
    ...prefix,
    'greeter',
    '--display',
    `:${display}`,
    '--auth',
    cookie,
    ...(profile === null ? [] : ['--session', profile]),
  ]
  await clear_secret(seat)
  const child = await spawn_ask(argv, greeter_env(display, cookie, seat))
  if (child instanceof Error) return null
  track(live, child)
  return ask_output(child)
}
const listed_account = async (name) => {
  const text = await readFile('/etc/passwd', { encoding: 'utf8' }).catch(the_null)
  return text === null ? null : find_user(text, name)
}
const account_from = (action, listed) => {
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
const resolve_account = async (action) => account_from(action, await listed_account(action.user))
export const session_argv = (prefix, display, profile, user, seat = null) => [
  ...prefix,
  'session',
  '--attach',
  `:${display}`,
  '--session',
  profile,
  '--user',
  user,
  ...(seat === null ? [] : ['--seat', seat.id]),
]
export const session_spawn_options = (argv, child_env) => ({
  args: argv.slice(1),
  env: child_env,
  stdin: 'inherit',
  stdout: 'inherit',
  stderr: 'inherit',
})
const spawn_session = (argv, child_env) =>
  attempt(() => new Command(argv[0], session_spawn_options(argv, child_env)).spawn())
const exit_status = async (child) => {
  const status = await child.status.catch(the_error)
  return status instanceof Error ? status : { code: status.code, signal: status.signal }
}
const run_session = async ({ prefix, display, cookie, profile, user, live, seat }) => {
  await clear_display_file(seat)
  const argv = session_argv(prefix, display, profile, user.name, seat)
  const child = await spawn_session(argv, session_child_env(user, display, cookie, seat, profile))
  if (child instanceof Error) {
    await clear_secret(seat)
    return child
  }
  track(live, child)
  const status = await exit_status(child)
  await clear_secret(seat)
  return status
}
const prepare_login = async (io, { cookie, seat, action }) => {
  const user = await io.account(action)
  if (user instanceof Error) {
    console.error(`dominux: ${user.message}`)
    return null
  }
  const given = await io.give({ path: cookie, uid: user.uid, gid: user.gid, seat: seat.id })
  if (given instanceof Error) {
    console.error(`dominux: ${given.message}`)
    return null
  }
  return user
}
const log_session_result = (result) => {
  if (result instanceof Error) console.error(`dominux: session: ${result.message}`)
  else if (result.code !== 0) console.error(`dominux: session exited (${result.code ?? result.signal ?? 'unknown'})`)
}
const loop = async ({ io, display, cookie, profile, live, seat }) => {
  const prefix = await io.prefix()
  while (!live.stopped) {
    const action = await race_stop(io.ask({ prefix, display, cookie, live, seat, profile }), live)
    if (action === STOPPED || live.stopped) return 0
    if (action === null || action.action === 'unavailable') return null
    if (action.action !== 'login') return { systemctl: [action.action] }
    const user = await prepare_login(io, { cookie, seat, action })
    if (live.stopped) return 0
    if (user === null) continue
    const chosen = login_profile(action, profile)
    const result = await race_stop(
      io.run_session({ prefix, display, cookie, profile: chosen, user, live, seat }),
      live,
    )
    if (result === STOPPED || live.stopped) return 0
    log_session_result(result)
  }
  return 0
}
const systemctl = (argv) => run_inherit(['systemctl', ...argv]).catch(the_error)
const DEFAULTS = Object.freeze({
  read_state,
  mode: mode_for,
  cookie: create_cookie,
  login_cookies: ({ seat, user }) =>
    create_login_cookies({ display: seat.display, authDir: seat.authDir, uid: user.uid, gid: user.gid }),
  cleanup_cookies: ({ cookies }) => remove_login_cookies(cookies),
  prepare_seat: ({ seat }) => prepare_seat_dir(seat),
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
  env: session_child_env(user, seat.display, cookie, seat, profile),
})
const login_server = async (io, { seat, state, live, cookies }) =>
  io.start_server({ display: seat.display, cookie: cookies.root, state, live, seat })
const login_session = (io, { seat, profile, live, prefix, user, cookies }) =>
  io.run_session({
    prefix,
    display: seat.display,
    cookie: cookies.user,
    profile,
    user,
    live,
    seat,
  })
export const fresh_login_cycle = async ({ io, seat, state, profile, live, prefix, action }) => {
  const user = await io.account(action)
  if (user instanceof Error) return user
  const cookies = await io.login_cookies({ seat, user })
  if (cookies instanceof Error) return cookies
  const server = await login_server(io, { seat, state, live, cookies })
  if (server instanceof Error) {
    await io.cleanup_cookies({ cookies })
    return server
  }
  const chosen = login_profile(action, profile)
  const result = await login_session(io, { seat, profile: chosen, live, prefix, user, cookies })
  await io.stop_server({ server, live })
  await io.cleanup_cookies({ cookies })
  return result
}
const report_graphical = async (io, outcome) => {
  if (outcome instanceof Error) {
    console.error(`dominux: display manager: ${outcome.message}`)
    return 1
  }
  if (outcome === null) {
    console.error('dominux: the graphical greeter did not return an action; exiting for a restart')
    return 1
  }
  if (typeof outcome === 'object') {
    await io.systemctl(outcome.systemctl)
    return 0
  }
  return outcome
}
const open_graphical = async (io, { display, cookie, state, live, seat }) => {
  const server = await io.start_server({ display, cookie, state, live, seat })
  if (live.stopped) {
    await io.stop_server({ server, live })
    return { server, result: 0 }
  }
  if (server instanceof Error) {
    console.error(server.message)
    return { server, result: 1 }
  }
  return { server }
}
const graphical = async (io, context) => {
  const { display, cookie, profile, live, seat } = context
  const opened = await open_graphical(io, context)
  if ('result' in opened) return opened.result
  const outcome = await io.loop({ io, display, cookie, profile, live, seat }).catch(the_error)
  await io.stop_server({ server: opened.server, live })
  return report_graphical(io, outcome)
}
const seat_config_of = async (io) => {
  const loader = io.read_seats ?? (() => load_config(DEFAULT_CONFIG_PATH))
  const loaded = await Promise.resolve().then(loader).catch(the_error)
  return loaded instanceof Error || !loaded?.ok ? null : loaded
}
const loaded_seats = (loaded) => Object.values(loaded.config.seats).filter((seat) => seat.dm !== false)
const has_shared_card = (seat) => seat.cards.some((card) => card.shared === true)
const multi_seat_needed = (loaded) => {
  const seats = loaded_seats(loaded)
  return seats.length > 1 || seats.some(has_shared_card)
}
const wants_coordinator = async (flags, io) => {
  if (flags.coordinator === true) return true
  if (flags.seat !== undefined || flags.fresh === true) return false
  const loaded = await seat_config_of(io)
  if (loaded === null) return false
  return loaded.defaulted === false || multi_seat_needed(loaded)
}
const run_worker = async (flags, io) => (await import('./worker.js')).run_fresh_seat(flags, io)
const run_coordinator_mode = async (flags, io) => {
  const coordinator = await import('./coordinator.js')
  const loaded = await seat_config_of(io)
  return coordinator.run_coordinator(flags, { ...io, ...(loaded === null ? {} : { loaded }) })
}
const non_graphical = async (io, mode, flags) => {
  if (mode === 'tui') {
    if (flags.dryRun !== true) return io.tui(flags)
    console.log('greeter:  tui (no graphical display or greeter)')
    return 0
  }
  if (flags.dryRun === true) console.log('greeter:  unavailable (no graphical display or greeter)')
  else console.error('dominux: no graphical display or greeter is available; refusing to start the console picker')
  return 1
}
const graphical_target = async (flags, state) => {
  const display = display_of(flags, state)
  if (display === null) {
    console.error(`dominux: bad display: ${flags.display ?? state.display}`)
    return { error: true }
  }
  const seat = seat_descriptor({ flags: { ...flags, display }, state, env: { XDG_VTNR: env('XDG_VTNR') } })
  const profile = seat.profile || String(flags.session ?? state.session ?? DEFAULT_SESSION)
  return { display, seat, profile }
}
const dry_run_plan = async (io, { display, seat, state, profile }) => {
  const planned = cookie_path(display, seat.authDir, { stem: 'root' })
  const argv = await server_command(display, server_options(state, planned, seat)).catch(the_error)
  console.log(`seat:     ${seat.id} (vt ${seat.vt ?? 'none'}, ${seat.vtMode})`)
  console.log(`display:  :${display}`)
  console.log(`server:   ${argv instanceof Error ? '(unavailable)' : argv.join(' ')}`)
  console.log(
    `greeter:  ${
      [...await io.prefix(), 'greeter', '--display', `:${display}`, '--auth', planned, '--session', profile].join(' ')
    }`,
  )
  console.log(
    `session:  ${
      [...await io.prefix(), 'session', '--attach', `:${display}`, '--session', profile, '--seat', seat.id].join(' ')
    }`,
  )
  return 0
}
const run_graphical = async (io, { state, display, seat, profile }) => {
  await io.prepare_seat({ seat })
  const cookie = await io.cookie({ display, seat: seat.id, root: seat.authDir, stem: 'root' })
  if (cookie instanceof Error) {
    console.error(`dominux: ${cookie.message}`)
    return 1
  }
  const live = create_live_state()
  const unwatch = io.watch(live)
  try {
    return await graphical(io, { display, cookie, state, profile, live, seat })
  } finally {
    if (typeof unwatch === 'function') unwatch()
  }
}
export const run = async (flags = {}, overrides = {}) => {
  const io = { ...DEFAULTS, ...overrides }
  if (flags.fresh === true) return run_worker(flags, io)
  if (await wants_coordinator(flags, io)) return run_coordinator_mode(flags, io)
  const state = await io.read_state(flags)
  if (flags.list === true) return io.tui(flags)
  const mode = await io.mode(flags, state)
  if (mode !== 'graphical') return non_graphical(io, mode, flags)
  const target = await graphical_target(flags, state)
  if (target.error === true) return 1
  if (flags.dryRun === true) return dry_run_plan(io, { ...target, state })
  return run_graphical(io, { ...target, state })
}
