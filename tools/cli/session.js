// session — start the server, the components and the window manager from an
// editable profile. Host pieces are inherited in nested mode; otherwise the
// session prefers a system binary, then a drop-in under share/dominux/contrib/bundle.

import { readFile, writeFile, mkdir, remove, chmod, env } from 'rt:io'
import { Command } from 'rt:process'
import { CONFIG_DIR, STATE_DIR, CACHE_DIR, RUNTIME_DIR, VERSION } from './paths.js'
import { SOURCE_SHARE, exe_path, flag_set, stat_of, read_lock } from './layout.js'
import { build_env } from '../session/env.js'
import {
  i3_config,
  i3_config_dir,
  i3_config_path,
  i3_status_path,
  i3status_config,
  wm_basename,
} from '../session/i3.js'
import { spawn_shell, supervise, pump, kill_quietly } from '../session/children.js'
import { DEFAULT_SESSION, ensure_profiles, list_profiles, read_profile } from '../session/profile.js'
import { COMPONENTS, MODES, package_manager, packages_for, resolve_all } from '../session/components.js'
import {
  daemon_commands,
  launcher_command,
  session_env,
  summarize,
  terminal_command,
  theme_commands,
  wm_command,
} from '../session/plan.js'
import {
  bundle_binaries,
  ensure_theme,
  ensure_wallpaper,
  path_binaries,
  present_sockets,
  theme_dir,
  theme_source,
} from '../session/assets.js'
import { wallpaper_path } from '../session/wallpaper.js'

const SERVER_ENTRY = `${SOURCE_SHARE}/src/main.js`

const the_error = (error) => error
const the_null = () => null

const CONFIG = `${CONFIG_DIR}/session.json`
const LOG = `${STATE_DIR}/dominux.log`
const SESSION_RUNTIME = `${STATE_DIR}/runtime`
const SESSION_SOCKET = `${SESSION_RUNTIME}/i3/ipc-socket`
const LOCK = `${STATE_DIR}/session.lock`
const WAIT_MS = 15000
const POLL_MS = 100

const DEFAULTS = Object.freeze({
  display: 1,
  noauth: true,
  nested: false,
  headless: false,
  refresh: null,
  session: DEFAULT_SESSION,
  wm: null,
  apps: null,
  serverArgs: [],
})

const socket_of = (display) => `/tmp/.X11-unix/X${display}`
const display_lock = (display) => `/tmp/.X${display}-lock`

const release_display = async (display) => {
  await remove(socket_of(display)).catch(the_error)
  await remove(display_lock(display)).catch(the_error)
}

const exists = async (path) => !((await stat_of(path)) instanceof Error)

const occupied = async (display) => (await exists(socket_of(display))) || (await exists(display_lock(display)))

const find_display = async (start) => {
  for (let display = start; display < start + 100; display++) {
    if (!await occupied(display)) return display
  }
  return null
}

const load_config = async () => {
  const text = await readFile(CONFIG, { encoding: 'utf8' }).catch(the_null)
  if (text === null) return { ...DEFAULTS }
  const parsed = await Promise.resolve().then(() => JSON.parse(text)).catch(the_error)
  if (parsed instanceof Error) throw new Error(`${CONFIG} is not valid JSON: ${parsed.message}`)
  return { ...DEFAULTS, ...parsed }
}

const ensure_config = async (config, flags) => {
  if (flags.dryRun) return
  await mkdir(CONFIG_DIR)
  await mkdir(STATE_DIR)
  if (!await exists(CONFIG)) await writeFile(CONFIG, JSON.stringify(config, null, 2) + '\n')
}

const quote = (arg) => (/^[A-Za-z0-9_./:@%+=,-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`)
const command_line = (argv) => argv.map(quote).join(' ')

const server_argv = (exe, display, config) => {
  const argv = [exe, 'run', SERVER_ENTRY, '--', `:${display}`]
  if (config.noauth !== false) argv.push('-noauth')
  if (config.nested) argv.push('-nested')
  if (config.headless) argv.push('-headless')
  if (config.refresh !== null && config.refresh !== undefined) argv.push('-refresh', String(config.refresh))
  for (const arg of config.serverArgs ?? []) argv.push(String(arg))
  return argv
}

const wait_for = async (path, child) => {
  let exited = false
  child?.status?.then(() => { exited = true }, () => { exited = true })
  const deadline = Date.now() + WAIT_MS
  while (Date.now() < deadline) {
    if (await exists(path)) return true
    if (exited) return false
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
  }
  return false
}

const tail = async (lines = 20) => {
  const text = await readFile(LOG, { encoding: 'utf8' }).catch(the_null)
  if (text === null) return '(no log)'
  return text.trimEnd().split('\n').slice(-lines).join('\n')
}

const write_lock = async (server, display, session) => {
  const lock = { pid: server.pid, version: VERSION, display, session, startedAt: new Date().toISOString() }
  await writeFile(LOCK, JSON.stringify(lock) + '\n')
}

const pid_is_server = async (pid) => {
  const bytes = await readFile(`/proc/${pid}/cmdline`).catch(the_null)
  if (bytes === null) return false
  return new TextDecoder().decode(bytes).includes(SERVER_ENTRY)
}

const stop_session = async () => {
  const lock = await read_lock(STATE_DIR)
  if (lock === null) return 0
  const pid = Number(lock.pid)
  if (!Number.isInteger(pid) || pid <= 0 || !await pid_is_server(pid)) {
    await remove(LOCK).catch(the_error)
    return 0
  }
  const result = await new Command('kill', { args: ['-TERM', String(pid)] }).status().catch(the_error)
  await remove(LOCK).catch(the_error)
  if (result instanceof Error) {
    console.error(`dominux: could not stop the session (${result.message})`)
    return 1
  }
  await release_display(Number(lock.display))
  console.log(`dominux: stopped :${lock.display}`)
  return 0
}

const profile_for = async (config, flags) => {
  const name = flags.session !== undefined ? String(flags.session) : String(config.session ?? DEFAULT_SESSION)
  const profile = await read_profile(CONFIG_DIR, name)
  const explicit = flags.session !== undefined || (config.session !== undefined && config.session !== DEFAULT_SESSION)
  if (flags.wm !== undefined) profile.wm = String(flags.wm)
  else if (!explicit && typeof config.wm === 'string' && config.wm !== '') profile.wm = config.wm
  if (flags.apps !== undefined) profile.apps = String(flags.apps).split(',').map((app) => app.trim()).filter(Boolean)
  else if (!explicit && Array.isArray(config.apps)) profile.apps = config.apps.map(String)
  return profile
}

const probe_context = async (nested, flags) => {
  const components = Object.keys(COMPONENTS)
  const binaries = await path_binaries(env('PATH'))
  const bundle = await bundle_binaries(SOURCE_SHARE, components)
  const sockets = await present_sockets(RUNTIME_DIR, ['bus', 'pipewire-0', 'pulse/native'])
  const inheritedBus = sockets.has('bus') || typeof env('DBUS_SESSION_BUS_ADDRESS') === 'string'
  const prefer = flag_set(flags, 'inherit') ? 'inherit' : flag_set(flags, 'bundle') ? 'bundle' : null
  return {
    nested,
    binaries,
    bundle,
    sockets,
    inheritedBus,
    prefer,
    env: {
      DBUS_SESSION_BUS_ADDRESS: env('DBUS_SESSION_BUS_ADDRESS'),
      PIPEWIRE_REMOTE: env('PIPEWIRE_REMOTE'),
      PULSE_SERVER: env('PULSE_SERVER'),
    },
  }
}

const ensure_file = async (path, text) => {
  if (await exists(path)) return
  await writeFile(path, text)
}

const ensure_session_assets = async (profile, terminal, launcher, name) => {
  await ensure_profiles(CONFIG_DIR)
  await ensure_theme(theme_source(SOURCE_SHARE), theme_dir(CONFIG_DIR))
  await mkdir(SESSION_RUNTIME).catch(the_error)
  await chmod(SESSION_RUNTIME, 0o700).catch(the_error)
  await mkdir(`${SESSION_RUNTIME}/i3`).catch(the_error)
  if (wm_basename(profile.wm) !== 'i3') return
  await mkdir(i3_config_dir(STATE_DIR, name))
  const status = i3_status_path(STATE_DIR, name)
  await ensure_file(status, i3status_config())
  await ensure_file(i3_config_path(STATE_DIR, name), i3_config({
    terminal: terminal ?? 'i3-sensible-terminal',
    launcher: launcher ?? 'dmenu_run',
    statusConfig: status,
  }))
}

const print_plan = ({ display, session, profile, resolved, argv, wm, apps, daemons, theme, log, binaries }) => {
  console.log(`session:  ${session} (${profile.label})`)
  console.log(`display:  :${display}`)
  console.log(`server:   ${command_line(argv)}`)
  const manager = package_manager(binaries)
  for (const entry of summarize(resolved)) {
    console.log(`component ${entry.id.padEnd(10)} ${entry.mode.padEnd(7)} ${entry.binary ?? ''}`.trimEnd())
    if (entry.mode === MODES.MISSING) console.log(`  install  ${packages_for(entry.id, manager).join(' ') || '(no package mapping)'}`)
  }
  for (const command of daemons) console.log(`daemon:   ${command.id}: ${command_line(command.argv)}`)
  for (const command of theme) console.log(`theme:    ${command.id}: ${command_line(command.argv)}`)
  if (wm !== null) console.log(`wm:       ${wm}`)
  for (const app of apps) console.log(`app:      ${app}`)
  console.log(`log:      ${log}`)
}

const start_daemons = async (commands, env) => {
  const supervised = []
  for (const command of commands) {
    const child = spawn_shell(command_line(command.argv), env)
    if (command.waitFor !== undefined && !await wait_for(command.waitFor, child)) {
      kill_quietly(child)
      return { error: `${command.id} did not open ${command.waitFor}`, supervised }
    }
    if (command.supervise) supervised.push(child)
  }
  return { error: null, supervised }
}

const start_theme = async (commands, env) => {
  for (const command of commands) {
    const child = spawn_shell(command_line(command.argv), env)
    if (command.id === 'xresources') await child.status.catch(the_error)
  }
}

const launch = async (config, flags) => {
  const requested = flags.display !== undefined ? Number(flags.display) : Number(config.display)
  const display = await find_display(Number.isInteger(requested) ? requested : 1)
  if (display === null) {
    console.error('dominux: no free X display found')
    return 1
  }
  if (flag_set(flags, 'nested')) config.nested = true
  if (flag_set(flags, 'headless')) config.headless = true
  if (flags.refresh !== undefined) config.refresh = Number(flags.refresh)

  const profile = await profile_for(config, flags).catch(the_error)
  if (profile instanceof Error) {
    console.error(`dominux: ${profile.message}`)
    return 1
  }
  const context = await probe_context(config.nested === true, flags)
  const resolved = resolve_all(profile.components, context)
  const themeDir = theme_dir(CONFIG_DIR)
  const terminal = terminal_command(resolved, themeDir)
  const launcher = launcher_command(resolved, themeDir)
  const wm = wm_command(profile, i3_config_path(STATE_DIR, profile.name))
  const extra = session_env(resolved, SESSION_RUNTIME, profile)
  const keepRuntime = flag_set(flags, 'inherit')
  const child_env = build_env({ display, runtime: SESSION_RUNTIME, socket: SESSION_SOCKET, session: profile.name, extra, nested: config.nested === true, keepRuntime })
  const exe = await exe_path()
  const argv = server_argv(exe, display, config)
  const daemons = daemon_commands(resolved, context.binaries, SESSION_RUNTIME)
  const theme = theme_commands(resolved, context.binaries, themeDir, wallpaper_path(CACHE_DIR))
  const apps = profile.apps ?? []

  if (flags.dryRun || flag_set(flags, 'plan')) {
    print_plan({ display, session: profile.name, profile, resolved, argv, wm, apps, daemons, theme, log: LOG, binaries: context.binaries })
    return 0
  }

  await ensure_config(config, flags)
  await ensure_session_assets(profile, terminal, launcher, profile.name)
  await ensure_wallpaper(CACHE_DIR)
  await writeFile(LOG, '')
  const child = new Command(argv[0], {
    args: argv.slice(1),
    stdin: 'inherit',
    stdout: 'piped',
    stderr: 'piped',
  }).spawn()
  pump(child.stdout, LOG).catch(the_error)
  pump(child.stderr, LOG).catch(the_error)

  if (!await wait_for(socket_of(display), child)) {
    console.error(`dominux: the server did not open ${socket_of(display)}`)
    console.error(await tail())
    kill_quietly(child)
    return 1
  }
  await write_lock(child, display, profile.name)
  console.log(`dominux: ${profile.name} listening on :${display} (${LOG})`)
  await remove(SESSION_SOCKET).catch(the_error)

  const daemon_result = await start_daemons(daemons, child_env)
  if (daemon_result.error !== null) {
    console.error(`dominux: ${daemon_result.error}`)
    console.error(await tail())
    kill_quietly(child)
    for (const spawned of daemon_result.supervised) kill_quietly(spawned)
    return 1
  }

  await start_theme(theme, child_env)
  const children = [child, ...daemon_result.supervised]
  if (wm !== null) children.push(spawn_shell(wm, child_env))
  for (const app of apps) children.push(spawn_shell(app, child_env))

  const code = await supervise(children, flag_set(flags, 'service'))
  await remove(LOCK).catch(the_error)
  await release_display(display)
  return code
}

export const run = async (argv, flags = {}) => {
  if (flag_set(flags, 'sessionList')) {
    const profiles = await list_profiles(CONFIG_DIR)
    const width = Math.max(...profiles.map((profile) => profile.name.length), 8)
    for (const profile of profiles) console.log(`${profile.name.padEnd(width)}  ${profile.label} — ${profile.description}`)
    return 0
  }
  if (flags.stop) return stop_session()
  const config = await load_config().catch(the_error)
  if (config instanceof Error) {
    console.error(`dominux: ${config.message}`)
    return 1
  }
  return launch(config, flags)
}
