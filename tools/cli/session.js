// session — start the server, the components and the window manager from an
// editable profile. Host pieces are inherited in nested mode; otherwise the
// session prefers a system binary, then a drop-in under share/dominux/contrib/bundle.

import { readFile, writeFile, mkdir, remove, chmod, rename, env } from 'rt:io'
import { Command } from 'rt:process'
import { CONFIG_DIR, STATE_DIR, CACHE_DIR, RUNTIME_DIR, VERSION } from './paths.js'
import { SOURCE_SHARE, SERVER_BINARY, SHIM_NAME, WAYLAND_LIB, exe_path, find_native, flag_set, lib_dir, read_lock, server_bin, stat_of } from './layout.js'
import { run_text } from './exec.js'
import { build_env, wayland_display } from '../session/env.js'
import {
  i3_config,
  i3_config_dir,
  i3_config_path,
  wm_basename,
} from '../session/i3.js'
import { spawn_shell, supervise, pump, kill_quietly, describe_status } from '../session/children.js'
import { close_session, merge_pam_env, open_session, pam_env } from '../session/pam.js'
import { DEFAULT_SESSION, ensure_profiles, list_profiles, read_profile } from '../session/profile.js'
import { MODES, package_manager, packages_for, resolve_all } from '../session/components.js'
import {
  bar_argv,
  daemon_commands,
  launcher_command,
  session_env,
  summarize,
  terminal_command,
  theme_commands,
  wm_command,
} from '../session/plan.js'
import { ensure_theme, ensure_wallpaper, theme_dir, theme_source, wallpaper_file } from '../session/assets.js'
import { install_fonts } from '../session/fonts.js'
import { probe_context } from '../session/probe.js'
import { session_runtime, session_socket } from '../session/runtime.js'
import { attach_display, attach_plan, attach_requested, display_lock, missing_socket, socket_of } from '../session/attach.js'
import { wait_for } from '../session/wait.js'
import { DEFAULT_CONFIG as DEFAULT_BAR_CONFIG } from '../../src/bar/config.js'
import { display_path_in, milli_from_dpi, scale_of, write_display } from '../../src/display.js'

const SERVER_ENTRY = `${SOURCE_SHARE}/src/main.js`

const the_error = (error) => error
const the_null = () => null

const CONFIG = `${CONFIG_DIR}/session.json`
const BAR_CONFIG = `${CONFIG_DIR}/bar.json`
const LOG = `${STATE_DIR}/dominux.log`
const RUNTIME_ROOT = `${STATE_DIR}/runtime`
const LOCK = `${STATE_DIR}/session.lock`
const DEFAULT_DPI = 96
const DPI_RESOURCES = `${STATE_DIR}/Xft.dpi`

const DEFAULTS = Object.freeze({
  display: 1,
  noauth: true,
  nested: false,
  headless: false,
  refresh: null,
  dpi: null,
  session: DEFAULT_SESSION,
  wm: null,
  apps: null,
  serverArgs: [],
})

const release_display = async (display) => {
  await remove(socket_of(display)).catch(the_error)
  await remove(display_lock(display)).catch(the_error)
}

const exists = async (path) => !((await stat_of(path)) instanceof Error)

const lock_pid = async (display) => {
  const text = await readFile(display_lock(display), { encoding: 'utf8' }).catch(the_null)
  if (text === null) return null
  const pid = Number.parseInt(text.trim(), 10)
  return Number.isInteger(pid) && pid > 0 ? pid : null
}

const occupied = async (display) => {
  const pid = await lock_pid(display)
  if (pid === null) {
    await release_display(display)
    return false
  }
  if (!((await stat_of(`/proc/${pid}/cmdline`)) instanceof Error)) return true
  await release_display(display)
  return false
}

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

const SERVER_FLAG = '--server'
const RUNTIME_BINARY = 'jsrex'

const server_options = (config) => {
  const options = []
  if (config.noauth !== false) options.push('-noauth')
  if (config.nested) options.push('-nested')
  if (config.headless) options.push('-headless')
  if (config.refresh !== null && config.refresh !== undefined) options.push('-refresh', String(config.refresh))
  for (const arg of config.serverArgs ?? []) options.push(String(arg))
  return options
}

const server_argv = (binary, display, config, marker = []) =>
  [binary, ...marker, '--', `:${display}`, ...server_options(config)]

const is_runtime = (path) => path.split('/').pop() === RUNTIME_BINARY

export const server_command = async (display, config) => {
  const binary = await server_bin()
  if (binary !== null) return server_argv(binary, display, config)
  const exe = await exe_path()
  if (is_runtime(exe)) return [exe, 'run', SERVER_ENTRY, '--', `:${display}`, ...server_options(config)]
  return server_argv(exe, display, config, [SERVER_FLAG])
}

const CLI_ENTRY = `${SOURCE_SHARE}/tools/dominux.js`

const bar_invocation = async () => {
  const exe = await exe_path()
  return is_runtime(exe) ? [exe, 'run', CLI_ENTRY] : [exe]
}

const bar_command = async (display) => bar_argv(await bar_invocation(), display)

// A crash or a stalled session ends in a service restart, and the previous
// log is the only record of why. Keep it as dominux.log.1 instead of truncating
// the evidence the restart was meant to preserve.
const rotate_log = async () => {
  await rename(LOG, `${LOG}.1`).catch(the_null)
  await writeFile(LOG, '')
}

const tail = async (lines = 20) => {
  const text = await readFile(LOG, { encoding: 'utf8' }).catch(the_null)
  if (text === null) return '(no log)'
  return text.trimEnd().split('\n').slice(-lines).join('\n')
}

const write_lock = async (server, display, session, pids = []) => {
  const lock = { pid: server.pid, version: VERSION, display, session, pids, startedAt: new Date().toISOString() }
  await writeFile(LOCK, JSON.stringify(lock) + '\n')
}

const pid_is_server = async (pid) => {
  const bytes = await readFile(`/proc/${pid}/cmdline`).catch(the_null)
  if (bytes === null) return false
  const command = new TextDecoder().decode(bytes)
  return command.includes(SERVER_ENTRY) || command.includes(`/${SERVER_BINARY}`) || command.includes(SERVER_FLAG)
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
  for (const child of lock.pids ?? []) await new Command('kill', { args: ['-TERM', String(child)] }).status().catch(the_error)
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

const preference = (flags) =>
  flag_set(flags, 'inherit') ? 'inherit' : flag_set(flags, 'bundle') ? 'bundle' : null

const sync_generated = async (path, text) => {
  const current = await readFile(path, { encoding: 'utf8' }).catch(the_null)
  const previous = await readFile(`${path}.default`, { encoding: 'utf8' }).catch(the_null)
  if (current === null || current === previous || previous === null) {
    if (current !== null && previous === null) await writeFile(`${path}.bak`, current)
    await writeFile(path, text)
    await writeFile(`${path}.default`, text)
  }
}

const ensure_session_assets = async (profile, runtime) => {
  await ensure_profiles(CONFIG_DIR)
  await ensure_theme(theme_source(SOURCE_SHARE), theme_dir(CONFIG_DIR))
  await remove(runtime, { recursive: true }).catch(the_error)
  await mkdir(runtime)
  await chmod(runtime, 0o700).catch(the_error)
  await mkdir(`${runtime}/i3`).catch(the_error)
}

const screen_dpi = async (display) => {
  const text = await run_text(['xdpyinfo', '-display', `:${display}`])
  if (text === null) return DEFAULT_DPI
  const match = /resolution:\s+(\d+)x(\d+)\s+dots per inch/.exec(text)
  if (match === null) return DEFAULT_DPI
  return Math.round((Number(match[1]) + Number(match[2])) / 2) || DEFAULT_DPI
}

const ensure_bar_config = async () => {
  if (await exists(BAR_CONFIG)) return
  await writeFile(BAR_CONFIG, JSON.stringify(DEFAULT_BAR_CONFIG, null, 2) + '\n')
}

const ensure_wm_config = async (profile, terminal, launcher, name, dpi) => {
  if (wm_basename(profile.wm) !== 'i3') return
  await mkdir(i3_config_dir(STATE_DIR, name)).catch(the_error)
  await sync_generated(i3_config_path(STATE_DIR, name), i3_config({
    terminal: terminal ?? 'i3-sensible-terminal',
    launcher: launcher ?? 'dmenu_run',
    dpi,
  }))
}

const write_dpi_resources = async (dpi) => {
  await writeFile(DPI_RESOURCES, `Xft.dpi:\t${dpi}\n`)
}

const print_plan = ({ display, session, profile, resolved, argv, wm, bar, apps, daemons, theme, log, binaries, wayland, mode }) => {
  console.log(`session:  ${session} (${profile.label})`)
  console.log(`display:  :${display}${mode === 'attach' ? ' (attached)' : ''}`)
  if (mode === 'attach') console.log('server:   (reused; not started)')
  else console.log(`server:   ${command_line(argv)}`)
  if (wayland.active) console.log(`wayland:  on (WAYLAND_DISPLAY=${wayland.name})`)
  else if (wayland.requested) console.log(`wayland:  off (${WAYLAND_LIB} is missing)`)
  else console.log('wayland:  off')
  const manager = package_manager(binaries)
  for (const entry of summarize(resolved)) {
    console.log(`component ${entry.id.padEnd(10)} ${entry.mode.padEnd(7)} ${entry.binary ?? ''}`.trimEnd())
    if (entry.mode === MODES.MISSING) console.log(`  install  ${packages_for(entry.id, manager).join(' ') || '(no package mapping)'}`)
  }
  for (const command of daemons) console.log(`daemon:   ${command.id}: ${command_line(command.argv)}`)
  for (const command of theme) console.log(`theme:    ${command.id}: ${command_line(command.argv)}`)
  if (wm !== null) console.log(`wm:       ${wm}`)
  if (bar !== null) console.log(`bar:      ${command_line(bar)}`)
  for (const app of apps) console.log(`app:      ${app}`)
  console.log(`log:      ${log}`)
}

const start_daemons = async (commands, env) => {
  const entries = []
  for (const command of commands) {
    const respawn = () => spawn_shell(command_line(command.argv), env)
    const child = respawn()
    if (command.waitFor !== undefined && !await wait_for(command.waitFor, child)) {
      kill_quietly(child)
      return { error: `${command.id} did not open ${command.waitFor}`, entries }
    }
    if (command.supervise) entries.push({ id: command.id, child, fatal: false, respawn, attempts: 0 })
  }
  return { error: null, entries }
}

// A theme command that fails is otherwise invisible: the desktop simply comes up
// without the wallpaper or the terminal palette and no one knows why.
const report_theme = (command) => (status) => {
  if (status?.success === true) return null
  console.error(`dominux: theme ${command.id} exited (${describe_status(status)})`)
  return null
}

const start_theme = async (commands, env) => {
  for (const command of commands) {
    const child = spawn_shell(command_line(command.argv), env)
    const observed = child.status.then(report_theme(command), report_theme(command))
    if (command.id === 'xresources') await observed
  }
}

const prepare = async (config, flags, display, attached = false) => {
  const profile = await profile_for(config, flags).catch(the_error)
  if (profile instanceof Error) return profile
  const runtime = session_runtime(RUNTIME_ROOT, profile.name, display)
  const display_file = attached && env('DOMINUX_DISPLAY') !== null ? env('DOMINUX_DISPLAY') : display_path_in(runtime)
  const libraries = await lib_dir()
  const waylandRequested = flag_set(flags, 'wayland') || config.wayland === true
  const waylandAvailable = waylandRequested && await find_native(WAYLAND_LIB) !== null
  const waylandActive = waylandRequested && waylandAvailable
  if (waylandRequested && !waylandAvailable && flag_set(flags, 'wayland')) {
    console.error(`dominux: --wayland requested but ${WAYLAND_LIB} is missing; continuing with X11 only`)
  }
  const wayland = { requested: waylandRequested, active: waylandActive, name: wayland_display(display) }
  const context = await probe_context({
    share: SOURCE_SHARE,
    runtime: RUNTIME_DIR,
    nested: config.nested === true,
    prefer: preference(flags),
  })
  const resolved = resolve_all(profile.components, context)
  const themeDir = theme_dir(CONFIG_DIR)
  const terminal = terminal_command(resolved, themeDir)
  const launcher = launcher_command(resolved, themeDir, await bar_invocation())
  const resident = typeof launcher === 'string' && launcher.endsWith(' launcher') ? `${launcher} --daemon` : null
  const wm = wm_command(profile, i3_config_path(STATE_DIR, profile.name))
  const extra = { ...session_env(resolved, runtime, profile), DOMINUX_DISPLAY: display_file }
  const keepRuntime = flag_set(flags, 'inherit')
  const env_options = { display, runtime, socket: session_socket(runtime), session: profile.name, extra, nested: config.nested === true, keepRuntime }
  const base_child_env = build_env({ ...env_options, wayland: wayland.active ? wayland.name : false })
  const base_wm_env = wayland.active ? build_env({ ...env_options, wayland: false }) : base_child_env
  const daemons = daemon_commands(resolved, context.binaries, runtime)
  const theme = theme_commands(resolved, context.binaries, themeDir, await wallpaper_file(CACHE_DIR, SOURCE_SHARE))
  const apps = profile.apps ?? []
  const bar = profile.bar === false || wm === null ? null : await bar_command(display)
  const shim_path = libraries === null ? await find_native(SHIM_NAME) : `${libraries}/${SHIM_NAME}`
  return {
    display,
    display_file,
    profile,
    runtime,
    libraries,
    wayland,
    resolved,
    binaries: context.binaries,
    daemons,
    theme,
    apps,
    bar,
    wm,
    resident,
    terminal,
    launcher,
    base_child_env,
    base_wm_env,
    shim_path,
  }
}

const shimmed = (child_env, shim_path) => shim_path === null
  ? child_env
  : { set: { ...child_env.set, LD_LIBRARY_PATH: shim_path.replace(/\/[^/]*$/, ''), DOMINUX_SHIM: shim_path }, unset: child_env.unset }

const session_dpi = async (config, display) =>
  Number.isInteger(Number(config.dpi)) && Number(config.dpi) > 0 ? Number(config.dpi) : await screen_dpi(display)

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

  const prepared = await prepare(config, flags, display)
  if (prepared instanceof Error) {
    console.error(`dominux: ${prepared.message}`)
    return 1
  }
  const { profile, runtime, libraries, wayland, wm, bar, apps, resident, terminal, launcher, theme, daemons } = prepared
  const argv = await server_command(display, config)

  if (flags.dryRun || flag_set(flags, 'plan')) {
    print_plan({ ...prepared, session: profile.name, argv, log: LOG })
    return 0
  }

  const pam = await open_session(display)
  const child_env = merge_pam_env(prepared.base_child_env, pam.env)
  const wm_env = wayland.active ? merge_pam_env(prepared.base_wm_env, pam.env) : child_env
  const bar_env = shimmed(child_env, prepared.shim_path)

  try {
    await ensure_config(config, flags)
    await ensure_bar_config()
    await ensure_session_assets(profile, runtime)
    await install_fonts(SOURCE_SHARE)
    await ensure_wallpaper(CACHE_DIR, SOURCE_SHARE)
    await rotate_log()
    const server_env = libraries === null
      ? { ...pam_env(pam.env) }
      : { LD_LIBRARY_PATH: libraries, DOMINUX_SHIM: `${libraries}/${SHIM_NAME}`, ...pam_env(pam.env) }
    server_env.DOMINUX_DISPLAY = prepared.display_file
    if (wayland.active) {
      server_env.DOMINUX_WAYLAND = '1'
      const runtime_dir = child_env.set.XDG_RUNTIME_DIR
      if (runtime_dir !== undefined) server_env.XDG_RUNTIME_DIR = runtime_dir
    }
    const child = new Command(argv[0], {
      args: argv.slice(1),
      env: server_env,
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
    const dpi = await session_dpi(config, display)
    await write_display(prepared.display_file, scale_of(milli_from_dpi(dpi)))
    await ensure_wm_config(profile, terminal, launcher, profile.name, dpi)
    await write_dpi_resources(dpi)
    theme.push({ id: 'dpi', argv: ['xrdb', '-merge', DPI_RESOURCES] })
    await write_lock(child, display, profile.name)
    console.log(`dominux: ${profile.name} listening on :${display} (${LOG})`)

    const daemon_result = await start_daemons(daemons, child_env)
    if (daemon_result.error !== null) {
      console.error(`dominux: ${daemon_result.error}`)
      console.error(await tail())
      kill_quietly(child)
      for (const spawned of daemon_result.entries) kill_quietly(spawned.child)
      return 1
    }

    const entries = [{ id: 'server', child, fatal: true, respawn: null, attempts: 0 }, ...daemon_result.entries]
    if (wm !== null) entries.push({ id: 'wm', child: spawn_shell(wm, wm_env), fatal: true, respawn: null, attempts: 0 })
    if (bar !== null) {
      const line = command_line(bar)
      const respawn = () => spawn_shell(line, bar_env)
      entries.push({ id: 'bar', child: respawn(), fatal: false, respawn, attempts: 0 })
    }
    if (resident !== null && wm !== null) {
      const respawn = () => spawn_shell(resident, child_env)
      entries.push({ id: 'launcher', child: respawn(), fatal: false, respawn, attempts: 0 })
    }
    for (const app of apps) entries.push({ id: app, child: spawn_shell(app, child_env), fatal: false, respawn: null, attempts: 0 })
    // The wallpaper setter must run after the window manager: i3 takes the root
    // window over on startup and drops a background pixmap set before it.
    await start_theme(theme, child_env)
    await write_lock(child, display, profile.name, entries.map((entry) => entry.child.pid))

    const code = await supervise(entries, flag_set(flags, 'service'))
    await remove(LOCK).catch(the_error)
    await release_display(display)
    return code
  } finally {
    await close_session(pam)
  }
}

const attach = async (config, flags) => {
  const display = attach_display({ flags, envDisplay: env('DISPLAY') })
  if (display === null) {
    console.error('dominux: --attach needs a display number, for example --attach :1')
    return 2
  }
  if (!await exists(socket_of(display))) {
    console.error(missing_socket(display))
    return 1
  }
  const prepared = await prepare(config, flags, display, true)
  if (prepared instanceof Error) {
    console.error(`dominux: ${prepared.message}`)
    return 1
  }
  const plan = attach_plan({ ...prepared, session: prepared.profile.name, argv: null, log: LOG })
  if (flags.dryRun || flag_set(flags, 'plan')) {
    print_plan(plan)
    return 0
  }

  const pam = await open_session(display, { user: flags.user })
  const child_env = merge_pam_env(prepared.base_child_env, pam.env)
  const wm_env = prepared.wayland.active ? merge_pam_env(prepared.base_wm_env, pam.env) : child_env
  const bar_env = shimmed(child_env, prepared.shim_path)

  try {
    await ensure_config(config, flags)
    await ensure_bar_config()
    await ensure_session_assets(prepared.profile, prepared.runtime)
    await install_fonts(SOURCE_SHARE)
    await ensure_wallpaper(CACHE_DIR, SOURCE_SHARE)
    await rotate_log()
    const dpi = await session_dpi(config, display)
    await write_display(prepared.display_file, scale_of(milli_from_dpi(dpi)))
    await ensure_wm_config(prepared.profile, prepared.terminal, prepared.launcher, prepared.profile.name, dpi)
    await write_dpi_resources(dpi)
    const theme = [...prepared.theme, { id: 'dpi', argv: ['xrdb', '-merge', DPI_RESOURCES] }]
    console.log(`dominux: attached ${prepared.profile.name} to :${display} (${LOG})`)

    const daemon_result = await start_daemons(prepared.daemons, child_env)
    if (daemon_result.error !== null) {
      console.error(`dominux: ${daemon_result.error}`)
      for (const spawned of daemon_result.entries) kill_quietly(spawned.child)
      return 1
    }

    const entries = [...daemon_result.entries]
    if (prepared.wm !== null) entries.push({ id: 'wm', child: spawn_shell(prepared.wm, wm_env), fatal: true, respawn: null, attempts: 0 })
    if (prepared.bar !== null) {
      const line = command_line(prepared.bar)
      const respawn = () => spawn_shell(line, bar_env)
      entries.push({ id: 'bar', child: respawn(), fatal: false, respawn, attempts: 0 })
    }
    if (prepared.resident !== null && prepared.wm !== null) {
      const respawn = () => spawn_shell(prepared.resident, child_env)
      entries.push({ id: 'launcher', child: respawn(), fatal: false, respawn, attempts: 0 })
    }
    for (const app of prepared.apps) entries.push({ id: app, child: spawn_shell(app, child_env), fatal: false, respawn: null, attempts: 0 })
    await start_theme(theme, child_env)

    // The server belongs to the caller: no lock, no socket release, no cgroup
    // sweep that would take the display manager down with the session.
    return await supervise(entries, flag_set(flags, 'service'), { sweep: false })
  } finally {
    await close_session(pam)
  }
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
  if (attach_requested(flags)) return attach(config, flags)
  return launch(config, flags)
}
