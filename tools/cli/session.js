// session — start the server, the components and the window manager from an
// editable profile. Host pieces are inherited in nested mode; otherwise the
// session prefers a system binary, then a drop-in under share/dominux/contrib/bundle.

import { readFile, writeFile, mkdir, remove, chmod, env } from 'rt:io'
import { Command } from 'rt:process'
import { CONFIG_DIR, STATE_DIR, CACHE_DIR, RUNTIME_DIR, VERSION } from './paths.js'
import { SERVER_BINARY, SOURCE_SHARE, SHIM_NAME, WAYLAND_LIB, find_native, flag_set, lib_dir } from './layout.js'
import { run_text } from './exec.js'
import { build_env, wayland_display } from '../session/env.js'
import { i3_config, i3_config_dir, i3_config_path, wm_basename } from '../session/i3.js'
import { pump, kill_quietly } from '../session/children.js'
import { close_session, merge_pam_env, open_session, pam_env } from '../session/pam.js'
import { ensure_profiles, list_profiles } from '../session/profile.js'
import { resolve_all } from '../session/components.js'
import {
  launcher_command,
  session_env,
  shell_join,
  terminal_command,
  theme_commands,
  wm_command,
} from '../session/plan.js'
import { build_session_services, load_session_overrides } from '../session/services.js'
import { ensure_theme, ensure_wallpaper, theme_dir, theme_source, wallpaper_file } from '../session/assets.js'
import { install_fonts } from '../session/fonts.js'
import { probe_context } from '../session/probe.js'
import { session_label, session_runtime, session_seat, session_seat_env, session_socket, session_vt } from '../session/runtime.js'
import { attach_display, attach_plan, attach_requested, missing_socket, socket_of } from '../session/attach.js'
import { wait_for } from '../session/wait.js'
import { display_path_in, milli_from_dpi, scale_of, write_display } from '../../src/display.js'
import { SERVER_ENTRY, SERVER_FLAG, server_command, bar_invocation, bar_command } from '../session/server.js'
import { seat_env_values, seat_hook, seat_server_env } from '../session/seat.js'
import { build_parked, create_park_registry, park_policy } from '../session/parking.js'

export { server_command }
import { load_config, ensure_config, profile_for, preference, ensure_bar_config } from '../session/config.js'
import { release_display, exists, find_display, stop_session } from '../session/display-lock.js'
import {
  clear_session_lock,
  list_session_locks,
  read_session_lock,
  session_lock_path,
  write_session_lock,
} from '../../src/seat/session-lock.js'
import { LOG, print_plan, start_theme, rotate_log, tail } from '../session/report.js'
import { supervisor_pids, supervisor_for, supervise_session, finish_supervisor } from '../session/supervisor.js'

const the_error = (error) => error
const the_null = () => null

const RUNTIME_ROOT = `${STATE_DIR}/runtime`
const PARK_RUN_DIR = '/run/dominux'
const DEFAULT_DPI = 96
const DPI_RESOURCES = `${STATE_DIR}/Xft.dpi`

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

const shimmed = (child_env, shim_path) => shim_path === null
  ? child_env
  : { set: { ...child_env.set, LD_LIBRARY_PATH: shim_path.replace(/\/[^/]*$/, ''), DOMINUX_SHIM: shim_path }, unset: child_env.unset }

const session_dpi = async (config, display) =>
  Number.isInteger(Number(config.dpi)) && Number(config.dpi) > 0 ? Number(config.dpi) : await screen_dpi(display)

export const prepare = async (config, flags, display, attached = false) => {
  const profile = await profile_for(config, flags).catch(the_error)
  if (profile instanceof Error) return profile
  const environment = seat_env_values()
  const hook = seat_hook(flags, environment)
  const seat = session_seat(flags, environment.DOMINUX_SEAT ?? environment.XDG_SEAT)
  const vt = session_vt(flags, environment.XDG_VTNR ?? environment.DOMINUX_VT)
  const runtime = session_runtime(RUNTIME_ROOT, profile.name, display, seat)
  const display_file = attached && env('DOMINUX_DISPLAY') !== null ? env('DOMINUX_DISPLAY') : display_path_in(runtime)
  const libraries = await lib_dir()
  const waylandRequested = flag_set(flags, 'wayland') || config.wayland === true
  const waylandAvailable = waylandRequested && await find_native(WAYLAND_LIB) !== null
  const waylandActive = waylandRequested && waylandAvailable
  if (waylandRequested && !waylandAvailable && flag_set(flags, 'wayland')) {
    console.error(`dominux: --wayland requested but ${WAYLAND_LIB} is missing; continuing with X11 only`)
  }
  const wayland = { requested: waylandRequested, active: waylandActive, name: wayland_display(display) }
  const overrides = await load_session_overrides(CONFIG_DIR, profile, flags)
  if (overrides instanceof Error) return overrides
  const probed = await probe_context({
    share: SOURCE_SHARE,
    runtime: RUNTIME_DIR,
    session_runtime: runtime,
    nested: config.nested === true,
    prefer: preference(flags),
  })
  const context = { ...probed, services: overrides }
  const resolved = resolve_all(profile.components, context)
  const themeDir = theme_dir(CONFIG_DIR)
  const terminal = terminal_command(resolved, themeDir)
  const launcher = launcher_command(resolved, themeDir, await bar_invocation())
  const resident = typeof launcher === 'string' && launcher.endsWith(' launcher') ? `${launcher} --daemon` : null
  const wm = wm_command(profile, i3_config_path(STATE_DIR, profile.name))
  const apps = profile.apps ?? []
  const bar = profile.bar === false || wm === null ? null : await bar_command(display)
  const vtMode = hook.vtMode ?? 'handover'
  const policy = park_policy({ vtMode, fastSwitch: !attached && (flag_set(flags, 'park') || hook.fastSwitch) })
  const server_config = hook.ownServer && hook.authFile !== null ? { ...config, noauth: false } : config
  const server_argv = attached ? null : await server_command(display, server_config, hook)
  const services = await build_session_services({
    profile, context, runtime, wayland, wm_command: wm, resident, bar_command: bar, apps,
    server_argv: policy.park ? null : server_argv, external_server: attached || policy.park, overrides,
  })
  if (!services.ok) return new Error(services.errors.map((item) => `${item.field}: ${item.message}`).join('; '))
  const extra = {
    ...session_env(services.rows, runtime, profile),
    ...seat_server_env(hook),
    ...session_seat_env(profile.name, display, seat, vt),
    DOMINUX_DISPLAY: display_file,
  }
  const keepRuntime = flag_set(flags, 'inherit')
  const env_options = { display, runtime, socket: session_socket(runtime), session: profile.name, extra, nested: config.nested === true, keepRuntime }
  const base_child_env = build_env({ ...env_options, wayland: wayland.active ? wayland.name : false })
  const base_wm_env = wayland.active ? build_env({ ...env_options, wayland: false }) : base_child_env
  const theme = theme_commands(resolved, context.binaries, themeDir, await wallpaper_file(CACHE_DIR, SOURCE_SHARE))
  const shim_path = libraries === null ? await find_native(SHIM_NAME) : `${libraries}/${SHIM_NAME}`
  return {
    display,
    display_file,
    seat: seat ?? 'seat0',
    vt,
    vtMode,
    park: policy.park,
    park_policy: policy,
    own_server: hook.ownServer,
    fast_switch: hook.fastSwitch,
    seat_hook: hook,
    seat_env: seat_server_env(hook),
    session_id: session_label(profile.name, display, seat),
    profile,
    runtime,
    libraries,
    wayland,
    resolved,
    binaries: context.binaries,
    services,
    theme,
    apps,
    bar,
    wm,
    resident,
    terminal,
    launcher,
    server_argv,
    argv: server_argv,
    base_child_env,
    base_wm_env,
    shim_path,
  }
}

const lock_busy = async (display) => {
  const path = session_lock_path(STATE_DIR, display)
  const result = await read_session_lock(path)
  if (!result.ok) return false
  if (await exists(`/proc/${result.lock.pid}`)) return true
  await clear_session_lock(path)
  return false
}

const free_display = async (start) => {
  let candidate = start
  for (let round = 0; round < 100; round++) {
    const display = await find_display(candidate)
    if (display === null) return null
    if (!await lock_busy(display)) return display
    candidate = display + 1
  }
  return null
}

const note_lock = (child, display, prepared, pids = []) =>
  write_session_lock(session_lock_path(STATE_DIR, display), {
    pid: child.pid,
    display,
    session: prepared.profile.name,
    seat: prepared.seat,
    version: VERSION,
    pids,
    startedAt: new Date().toISOString(),
  })

const note_parked = async (prepared, child, display) => {
  const registry = create_park_registry({ runDir: PARK_RUN_DIR })
  const record = build_parked({
    seat: prepared.seat,
    display,
    vt: prepared.vt,
    vtMode: prepared.vtMode,
    profile: prepared.profile.name,
    sessionId: prepared.session_id,
    serverPid: child.pid,
    cookies: prepared.seat_hook.authFile === null ? null : { user: prepared.seat_hook.authFile },
    displayFile: prepared.display_file,
    log: LOG,
    logindSessionId: env('XDG_SESSION_ID') ?? null,
  })
  const parked = await registry.park(record)
  if (parked instanceof Error) console.error(`dominux: cannot park the session: ${parked.message}`)
  return parked
}

const launch = async (config, flags) => {
  const requested = flags.display !== undefined ? Number(flags.display) : Number(config.display)
  const display = await free_display(Number.isInteger(requested) ? requested : 1)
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
  const { profile, runtime, libraries, wayland, terminal, launcher, theme } = prepared
  const argv = prepared.argv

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
    const server_env = {
      ...pam_env(pam.env),
      ...prepared.seat_env,
      ...(libraries === null ? {} : { LD_LIBRARY_PATH: libraries, DOMINUX_SHIM: `${libraries}/${SHIM_NAME}` }),
    }
    server_env.DOMINUX_DISPLAY = prepared.display_file
    if (wayland.active) {
      server_env.DOMINUX_WAYLAND = '1'
      const runtime_dir = child_env.set.XDG_RUNTIME_DIR
      if (runtime_dir !== undefined) server_env.XDG_RUNTIME_DIR = runtime_dir
    }
    const child = prepared.park
      ? new Command('/bin/sh', {
          args: ['-c', `exec ${shell_join(argv)} >> ${shell_join([LOG])} 2>&1`],
          env: server_env,
          stdin: 'null',
          stdout: 'null',
          stderr: 'null',
        }).spawn()
      : new Command(argv[0], {
          args: argv.slice(1),
          env: server_env,
          stdin: 'inherit',
          stdout: 'piped',
          stderr: 'piped',
        }).spawn()
    if (!prepared.park) {
      pump(child.stdout, LOG).catch(the_error)
      pump(child.stderr, LOG).catch(the_error)
    }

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
    await note_lock(child, display, prepared)
    if (prepared.park) await note_parked(prepared, child, display)
    console.log(`dominux: ${profile.name} listening on :${display} (${LOG})${prepared.park ? ' (parked)' : ''}`)

    const supervisor = supervisor_for({ prepared, child_env, wm_env, bar_env, server_child: child, sweep: true })
    const on_started = async () => {
      await start_theme(theme, child_env)
      await note_lock(child, display, prepared, supervisor_pids(supervisor))
    }
    const result = await supervise_session(supervisor, on_started)
    const code = await finish_supervisor(supervisor, result, flags)
    if (!prepared.park) {
      await clear_session_lock(session_lock_path(STATE_DIR, display))
      await release_display(display)
    }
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

    const supervisor = supervisor_for({ prepared, child_env, wm_env, bar_env, server_child: null, sweep: false })
    const result = await supervise_session(supervisor, () => start_theme(theme, child_env))
    return await finish_supervisor(supervisor, result, flags)
  } finally {
    await close_session(pam)
  }
}

const pid_is_server = async (pid) => {
  const bytes = await readFile(`/proc/${pid}/cmdline`).catch(the_null)
  if (bytes === null) return false
  const command = new TextDecoder().decode(bytes)
  return command.includes(SERVER_ENTRY) || command.includes(`/${SERVER_BINARY}`) || command.includes(SERVER_FLAG)
}

const stop_lock = async (entry) => {
  const result = await read_session_lock(entry.path)
  if (!result.ok) {
    await clear_session_lock(entry.path)
    return 0
  }
  const lock = result.lock
  if (await pid_is_server(lock.pid)) {
    await new Command('kill', { args: ['-TERM', String(lock.pid)] }).status().catch(the_error)
    for (const child of lock.pids) await new Command('kill', { args: ['-TERM', String(child)] }).status().catch(the_error)
  }
  const registry = create_park_registry({ runDir: PARK_RUN_DIR })
  if (typeof lock.seat === 'string' && Number.isInteger(lock.display)) {
    await registry.unpark(lock.seat, lock.display).catch(the_error)
  }
  await clear_session_lock(entry.path)
  await release_display(lock.display)
  console.log(`dominux: stopped :${lock.display}`)
  return 0
}

const stop_sessions = async (flags) => {
  if (flags.display !== undefined) {
    const display = Number(String(flags.display).replace(/^:/, ''))
    if (Number.isInteger(display) && display >= 0) {
      return stop_lock({ display, path: session_lock_path(STATE_DIR, display) })
    }
  }
  const locks = await list_session_locks(STATE_DIR)
  if (locks.length === 0) return stop_session()
  let code = 0
  for (const entry of locks) {
    const one = await stop_lock(entry)
    if (one !== 0) code = one
  }
  return code
}

export const run = async (argv, flags = {}) => {
  if (flag_set(flags, 'sessionList')) {
    const profiles = await list_profiles(CONFIG_DIR)
    const width = Math.max(...profiles.map((profile) => profile.name.length), 8)
    for (const profile of profiles) console.log(`${profile.name.padEnd(width)}  ${profile.label} — ${profile.description}`)
    return 0
  }
  if (flags.stop) return stop_sessions(flags)
  const config = await load_config().catch(the_error)
  if (config instanceof Error) {
    console.error(`dominux: ${config.message}`)
    return 1
  }
  if (attach_requested(flags)) {
    if (seat_hook(flags, seat_env_values()).ownServer) {
      console.error('dominux: --own-server cannot be combined with --attach')
      return 2
    }
    return attach(config, flags)
  }
  return launch(config, flags)
}
