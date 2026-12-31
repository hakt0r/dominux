import { env, readFile } from 'rt:io'
import { Command } from 'rt:process'
import { STATE_DIR, VERSION } from '../paths.js'
import { flag_set, SERVER_BINARY, SHIM_NAME } from '../layout.js'
import { SERVER_ENTRY, SERVER_FLAG } from '../../session/server.js'
import {
  DPI_THEME,
  ensure_wm_config,
  prepare,
  prepare_session_assets,
  session_dpi,
  shimmed,
  write_dpi_resources,
} from './setup.js'
import { shell_join } from '../../session/plan.js'
import { kill_quietly, pump } from '../../session/children.js'
import { close_session, merge_pam_env, pam_env } from '../../session/pam.js'
import { child_requested, keep_session, session_pam } from '../../session/keeper.js'
import { attach_display, attach_plan, missing_socket, socket_of } from '../../session/attach.js'
import { exists, find_display, release_display, stop_session } from '../../session/display-lock.js'
import {
  clear_session_lock,
  list_session_locks,
  read_session_lock,
  session_lock_path,
  write_session_lock,
} from '../../../src/seat/session-lock.js'
import { LOG, print_plan, start_theme, tail } from '../../session/report.js'
import { finish_supervisor, supervise_session, supervisor_for, supervisor_pids } from '../../session/supervisor.js'
import { build_parked, create_park_registry } from '../../session/parking.js'
import { wait_for } from '../../session/wait.js'
import {
  keyring_stdin_requested,
  read_env_secret,
  read_stdin_secret,
  unlock_session_keyring,
} from '../../session/keyring.js'
import { milli_from_dpi, scale_of, write_display } from '../../../src/display.js'
import { ensure_network } from '../../../src/net/ensure.js'
import { the_error, the_null } from '../../../src/async.js'
const PARK_RUN_DIR = '/run/dominux'
const report_network = (result) => {
  if (result.status === 'failed' && result.errors.length > 0) {
    console.warn(`dominux: network bring-up failed: ${result.errors.map((entry) => entry.message).join('; ')}`)
  }
  return result
}
const warm_network = () => ensure_network().then(report_network).catch(the_error)
const lock_busy = async (display) => {
  const path = session_lock_path(STATE_DIR, display), result = await read_session_lock(path)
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
const server_environment = (prepared, pam_env_value, child_env, libraries) => {
  const server_env = {
    ...pam_env_value,
    ...prepared.seat_env,
    ...(libraries === null ? {} : { LD_LIBRARY_PATH: libraries, DOMINUX_SHIM: `${libraries}/${SHIM_NAME}` }),
    DOMINUX_DISPLAY: prepared.display_file,
  }
  if (!prepared.wayland.active) return server_env
  server_env.DOMINUX_WAYLAND = '1'
  const runtime_dir = child_env.set.XDG_RUNTIME_DIR
  if (runtime_dir !== undefined) server_env.XDG_RUNTIME_DIR = runtime_dir
  return server_env
}
const spawn_server = (prepared, argv, server_env) =>
  prepared.park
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
const write_display_settings = async (config, display, prepared, theme) => {
  const dpi = await session_dpi(config, display)
  await write_display(prepared.display_file, scale_of(milli_from_dpi(dpi)))
  await ensure_wm_config(prepared.profile, prepared.terminal, prepared.launcher, prepared.profile.name, dpi)
  await write_dpi_resources(dpi)
  theme.push(DPI_THEME)
}
const has_secrets = (prepared) => (prepared.services?.rows ?? []).some((row) =>
  row?.name === 'secrets' && row.manager === 'session' && row.mode !== 'inherit'
)
const session_keyring = (prepared, password) => has_secrets(prepared) ? password : null
const env_secret_if_needed = async (flags, stdin_password) =>
  stdin_password === null && !keyring_stdin_requested(flags) ? await read_env_secret(env) : null
const discard_env_secret = async () => {
  await read_env_secret(env)
}
const unlock_keyring = (password, child_env, started = null) => {
  if (password === null || (started?.failed ?? []).includes('secrets')) return Promise.resolve(null)
  return unlock_session_keyring(password, child_env.set)
}
const supervise_launch = async (
  prepared,
  child_env,
  wm_env,
  bar_env,
  child,
  display,
  theme,
  flags,
  password = null,
) => {
  const supervisor = supervisor_for({ prepared, child_env, wm_env, bar_env, server_child: child, sweep: true })
  const on_started = async ({ started }) => {
    await start_theme(theme, child_env)
    await note_lock(child, display, prepared, supervisor_pids(supervisor))
    await unlock_keyring(password, child_env, started)
  }
  const result = await supervise_session(supervisor, on_started)
  const code = await finish_supervisor(supervisor, result, flags)
  if (!prepared.park) {
    await clear_session_lock(session_lock_path(STATE_DIR, display))
    await release_display(display)
  }
  return code
}
const plan_launch = async (config, flags, display) => {
  const prepared = await prepare(config, flags, display)
  if (prepared instanceof Error) {
    console.error(`dominux: ${prepared.message}`)
    return 1
  }
  print_plan({ ...prepared, session: prepared.profile.name, argv: prepared.argv, log: LOG })
  return 0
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
  if (flags.dryRun || flag_set(flags, 'plan')) return await plan_launch(config, flags, display)
  const is_child = child_requested(flags)
  const stdin_password = keyring_stdin_requested(flags) ? await read_stdin_secret() : null
  const kept = await keep_session(display, { user: flags.user, child: is_child })
  if (kept !== null) {
    await discard_env_secret()
    return kept
  }
  const prepared = await prepare(config, flags, display)
  if (prepared instanceof Error) {
    console.error(`dominux: ${prepared.message}`)
    return 1
  }
  const env_password = await env_secret_if_needed(flags, stdin_password)
  warm_network()
  const argv = prepared.argv
  const keyring_password = session_keyring(prepared, stdin_password ?? env_password)
  const pam = await session_pam(display, { child: is_child })
  const child_env = merge_pam_env(prepared.base_child_env, pam.env)
  const wm_env = prepared.wayland.active ? merge_pam_env(prepared.base_wm_env, pam.env) : child_env
  const bar_env = shimmed(child_env, prepared.shim_path)
  try {
    await prepare_session_assets(config, flags, prepared.profile, prepared.runtime)
    const envs = server_environment(prepared, pam_env(pam.env), child_env, prepared.libraries)
    const child = spawn_server(prepared, argv, envs)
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
    await write_display_settings(config, display, prepared, prepared.theme)
    await note_lock(child, display, prepared)
    if (prepared.park) await note_parked(prepared, child, display)
    console.log(
      `dominux: ${prepared.profile.name} listening on :${display} (${LOG})${prepared.park ? ' (parked)' : ''}`,
    )
    return await supervise_launch(
      prepared,
      child_env,
      wm_env,
      bar_env,
      child,
      display,
      prepared.theme,
      flags,
      keyring_password,
    )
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
  const is_child = child_requested(flags)
  const stdin_password = keyring_stdin_requested(flags) ? await read_stdin_secret() : null
  const dry = flags.dryRun || flag_set(flags, 'plan')
  if (!dry) {
    const kept = await keep_session(display, { user: flags.user, child: is_child })
    if (kept !== null) {
      await discard_env_secret()
      return kept
    }
  }
  const prepared = await prepare(config, flags, display, true)
  if (prepared instanceof Error) {
    console.error(`dominux: ${prepared.message}`)
    return 1
  }
  if (dry) {
    print_plan(attach_plan({ ...prepared, session: prepared.profile.name, argv: null, log: LOG }))
    return 0
  }
  const env_password = await env_secret_if_needed(flags, stdin_password)
  warm_network()
  const keyring_password = session_keyring(prepared, stdin_password ?? env_password)
  const pam = await session_pam(display, { user: flags.user, child: is_child })
  const child_env = merge_pam_env(prepared.base_child_env, pam.env)
  const wm_env = prepared.wayland.active ? merge_pam_env(prepared.base_wm_env, pam.env) : child_env
  const bar_env = shimmed(child_env, prepared.shim_path)
  try {
    await prepare_session_assets(config, flags, prepared.profile, prepared.runtime)
    const theme = [...prepared.theme]
    await write_display_settings(config, display, prepared, theme)
    console.log(`dominux: attached ${prepared.profile.name} to :${display} (${LOG})`)
    const supervisor = supervisor_for({ prepared, child_env, wm_env, bar_env, server_child: null, sweep: false })
    const on_started = async ({ started }) => {
      await start_theme(theme, child_env)
      await unlock_keyring(keyring_password, child_env, started)
    }
    const result = await supervise_session(supervisor, on_started)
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
    for (const child of lock.pids) {
      await new Command('kill', { args: ['-TERM', String(child)] }).status().catch(the_error)
    }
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
export { attach, launch, stop_sessions }
