import { chmod, env, mkdir, readFile, remove, writeFile } from 'rt:io'
import { CACHE_DIR, CONFIG_DIR, RUNTIME_DIR, STATE_DIR } from '../paths.js'
import { find_native, flag_set, lib_dir, SHIM_NAME, SOURCE_SHARE, WAYLAND_LIB } from '../layout.js'
import { run_text } from '../exec.js'
import { build_env, wayland_display } from '../../session/env.js'
import { i3_config, i3_config_dir, i3_config_path, wm_basename } from '../../session/i3.js'
import { ensure_profiles } from '../../session/profile.js'
import { resolve_all } from '../../session/components.js'
import { launcher_command, session_env, terminal_command, theme_commands, wm_command } from '../../session/plan.js'
import { build_session_services, load_session_overrides } from '../../session/services.js'
import { ensure_bar_config, ensure_config, preference, profile_for } from '../../session/config.js'
import { ensure_theme, ensure_wallpaper, theme_dir, theme_source, wallpaper_file } from '../../session/assets.js'
import { install_fonts } from '../../session/fonts.js'
import { probe_context } from '../../session/probe.js'
import {
  session_label,
  session_runtime,
  session_runtime_root,
  session_seat,
  session_seat_env,
  session_socket,
  session_vt,
} from '../../session/runtime.js'
import { bar_command, bar_invocation, server_command } from '../../session/server.js'
import { seat_env_values, seat_hook, seat_server_env } from '../../session/seat.js'
import { park_policy } from '../../session/parking.js'
import { display_path_in } from '../../../src/display.js'
import { rotate_log } from '../../session/report.js'
import { the_error, the_null } from '../../../src/async.js'
const DEFAULT_DPI = 96
const DPI_RESOURCES = `${STATE_DIR}/Xft.dpi`
const DPI_THEME = { id: 'dpi', argv: ['xrdb', '-merge', DPI_RESOURCES] }
const sync_generated = async (path, text) => {
  const current = await readFile(path, { encoding: 'utf8' }).catch(the_null)
  const previous = await readFile(`${path}.default`, { encoding: 'utf8' }).catch(the_null)
  if (current !== null && previous !== null && current !== previous) return
  if (current !== null && previous === null) await writeFile(`${path}.bak`, current)
  await writeFile(path, text)
  await writeFile(`${path}.default`, text)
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
  const match = text === null ? null : /resolution:\s+(\d+)x(\d+)\s+dots per inch/.exec(text)
  if (match === null) return DEFAULT_DPI
  return Math.round((Number(match[1]) + Number(match[2])) / 2) || DEFAULT_DPI
}
const ensure_wm_config = async (profile, terminal, launcher, name, dpi) => {
  if (wm_basename(profile.wm) !== 'i3') return
  await mkdir(i3_config_dir(STATE_DIR, name)).catch(the_error)
  await sync_generated(
    i3_config_path(STATE_DIR, name),
    i3_config({ terminal: terminal ?? 'i3-sensible-terminal', launcher: launcher ?? 'dmenu_run', dpi }),
  )
}
const write_dpi_resources = async (dpi) => writeFile(DPI_RESOURCES, `Xft.dpi:\t${dpi}\n`)
const shimmed = (child_env, shim_path) =>
  shim_path === null ? child_env : {
    set: { ...child_env.set, LD_LIBRARY_PATH: shim_path.replace(/\/[^/]*$/, ''), DOMINUX_SHIM: shim_path },
    unset: child_env.unset,
  }
const session_dpi = async (
  config,
  display,
) => (Number.isInteger(Number(config.dpi)) && Number(config.dpi) > 0 ? Number(config.dpi) : await screen_dpi(display))
const wayland_state = async (flags, config, display) => {
  const requested = flag_set(flags, 'wayland') || config.wayland === true
  const available = requested && await find_native(WAYLAND_LIB) !== null
  if (requested && !available && flag_set(flags, 'wayland')) {
    console.error(`dominux: --wayland requested but ${WAYLAND_LIB} is missing; continuing with X11 only`)
  }
  return { requested, active: requested && available, name: wayland_display(display) }
}
const prepare_inputs = async (config, flags, display, attached) => {
  const profile = await profile_for(config, flags).catch(the_error)
  if (profile instanceof Error) return profile
  const environment = seat_env_values(), hook = seat_hook(flags, environment)
  const seat = session_seat(flags, environment.DOMINUX_SEAT ?? environment.XDG_SEAT)
  const vt = session_vt(flags, environment.XDG_VTNR ?? environment.DOMINUX_VT)
  const runtime_dir = RUNTIME_DIR
  const runtime = session_runtime(session_runtime_root(runtime_dir), profile.name, display, seat)
  const display_file = attached && env('DOMINUX_DISPLAY') !== null ? env('DOMINUX_DISPLAY') : display_path_in(runtime)
  const libraries = await lib_dir()
  return { profile, environment, hook, seat, vt, runtime_dir, runtime, display_file, libraries }
}
const resolve_session = async (config, flags, display, attached, input) => {
  const { profile, hook, runtime } = input
  const wayland = await wayland_state(flags, config, display)
  const overrides = await load_session_overrides(CONFIG_DIR, profile, flags)
  if (overrides instanceof Error) return overrides
  const context = await probe_context({
    share: SOURCE_SHARE,
    runtime: RUNTIME_DIR,
    session_runtime: runtime,
    nested: config.nested === true,
    prefer: preference(flags),
  })
  return { wayland, overrides, context }
}
const plan_session = async (config, flags, display, attached, input, resolved) => {
  const { profile, runtime } = input
  const { wayland, overrides, context } = resolved
  const services_context = { ...context, services: overrides }
  const resolved_components = resolve_all(profile.components, services_context)
  const themeDir = theme_dir(CONFIG_DIR)
  const terminal = terminal_command(resolved_components, themeDir)
  const launcher = launcher_command(resolved_components, themeDir, await bar_invocation())
  const resident = typeof launcher === 'string' && launcher.endsWith(' launcher') ? `${launcher} --daemon` : null
  const wm = wm_command(profile, i3_config_path(STATE_DIR, profile.name)), apps = profile.apps ?? []
  const bar = profile.bar === false || wm === null ? null : await bar_command(display)
  const vtMode = input.hook.vtMode ?? 'handover'
  const policy = park_policy({ vtMode, fastSwitch: !attached && (flag_set(flags, 'park') || input.hook.fastSwitch) })
  const server_config = input.hook.ownServer && input.hook.authFile !== null ? { ...config, noauth: false } : config
  const server_argv = attached ? null : await server_command(display, server_config, input.hook)
  const services = await build_session_services({
    profile,
    context: services_context,
    runtime,
    wayland,
    wm_command: wm,
    resident,
    bar_command: bar,
    apps,
    server_argv: policy.park ? null : server_argv,
    external_server: attached || policy.park,
    overrides,
  })
  if (!services.ok) return new Error(services.errors.map((item) => `${item.field}: ${item.message}`).join('; '))
  return {
    services_context,
    resolved_components,
    themeDir,
    terminal,
    launcher,
    resident,
    wm,
    apps,
    bar,
    vtMode,
    policy,
    server_argv,
    services,
  }
}
const bus_inherited = (rows) => rows.some((row) => row?.name === 'dbus' && row.mode === 'inherit')
const bus_unset = (rows, env) =>
  'DBUS_SESSION_BUS_ADDRESS' in env || bus_inherited(rows) ? [] : ['DBUS_SESSION_BUS_ADDRESS']
const session_environment = (options) => {
  const { input, plan, config, display, flags, wayland } = options
  const { profile, runtime, runtime_dir, display_file, seat, vt, hook } = input
  const bus_env = session_env(plan.services.rows, runtime, profile)
  const extra = {
    ...bus_env,
    ...seat_server_env(hook),
    ...session_seat_env(profile.name, display, seat, vt),
    DOMINUX_DISPLAY: display_file,
  }
  const env_options = {
    display,
    runtime,
    socket: session_socket(runtime),
    session: profile.name,
    extra,
    extra_unset: bus_unset(plan.services.rows, bus_env),
    nested: config.nested === true,
    keepRuntime: flag_set(flags, 'inherit'),
    runtime_dir,
  }
  const base_child_env = build_env({ ...env_options, wayland: wayland.active ? wayland.name : false })
  const base_wm_env = wayland.active ? build_env({ ...env_options, wayland: false }) : base_child_env
  return { base_child_env, base_wm_env }
}
const prepare = async (config, flags, display, attached = false) => {
  const input = await prepare_inputs(config, flags, display, attached)
  if (input instanceof Error) return input
  const resolved = await resolve_session(config, flags, display, attached, input)
  if (resolved instanceof Error) return resolved
  const plan = await plan_session(config, flags, display, attached, input, resolved)
  if (plan instanceof Error) return plan
  const envs = session_environment({ input, plan, config, display, flags, wayland: resolved.wayland })
  const { profile, runtime, runtime_dir, display_file, seat, vt, libraries, hook } = input
  const { wayland, overrides, context } = resolved
  const theme = theme_commands(
    plan.resolved_components,
    plan.services_context.binaries,
    plan.themeDir,
    await wallpaper_file(CACHE_DIR, SOURCE_SHARE),
  )
  const shim_path = libraries === null ? await find_native(SHIM_NAME) : `${libraries}/${SHIM_NAME}`
  return {
    display,
    display_file,
    seat: seat ?? 'seat0',
    vt,
    vtMode: plan.vtMode,
    park: plan.policy.park,
    park_policy: plan.policy,
    own_server: hook.ownServer,
    fast_switch: hook.fastSwitch,
    seat_hook: hook,
    seat_env: seat_server_env(hook),
    session_id: session_label(profile.name, display, seat),
    profile,
    runtime,
    runtime_dir,
    uid: context.uid,
    libraries,
    wayland,
    resolved: plan.resolved_components,
    binaries: plan.services_context.binaries,
    services: plan.services,
    theme,
    apps: plan.apps,
    bar: plan.bar,
    wm: plan.wm,
    resident: plan.resident,
    terminal: plan.terminal,
    launcher: plan.launcher,
    server_argv: plan.server_argv,
    argv: plan.server_argv,
    base_child_env: envs.base_child_env,
    base_wm_env: envs.base_wm_env,
    shim_path,
  }
}
const prepare_session_assets = async (config, flags, profile, runtime) => {
  await ensure_config(config, flags)
  await ensure_bar_config()
  await ensure_session_assets(profile, runtime)
  await install_fonts(SOURCE_SHARE)
  await ensure_wallpaper(CACHE_DIR, SOURCE_SHARE)
  await rotate_log()
}
export {
  DEFAULT_DPI,
  DPI_THEME,
  ensure_wm_config,
  prepare,
  prepare_session_assets,
  session_dpi,
  shimmed,
  write_dpi_resources,
}
