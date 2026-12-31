import { args, exit } from 'rt:os'
import { env, readFile } from 'rt:io'
import { config_path, defaults, merge_config, resolve_xkb } from './config.js'
import { open_log } from './log.js'
import { create_state } from './server/state.js'
import { install_extensions } from './server/extensions.js'
import { display_path, read_display } from './display.js'
import { create_scale_control } from './server/scale.js'
import { create_xsettings } from './server/xsettings.js'
import { create_boot } from './server/boot.js'
import { create_bootfeed } from './server/bootfeed.js'
import { create_splash, install_key_capture, load_splash_assets } from './server/splash.js'
import { create_askpass } from './backend/askpass.js'
import { hide_cursor, show_cursor } from './backend/cursor.js'
import { apply_view } from 'rt:x11/server/view.js'
import { parse_xauth } from 'rt:x11/server/protocol/xauth.js'
import { open_display } from './backend/display.js'
import { create_keyboard, install_keyboard, load_default_keyboard_file } from './backend/xkb.js'
import { choose_display, report_displayfd } from './backend/displayfd.js'
import { flush_readbacks } from './server/render_ops.js'
import { serve } from './server/loop.js'
import { PHASE_NAMES } from './server/loop/phases.js'
import { create_server_metrics } from './inspect/server-metrics.js'
import { inspect_base } from './inspect/paths.js'
import { self_pid } from './inspect/pid.js'
import { presentation, VERSION } from './version.js'
import { the_null } from './async.js'
const SERVER_FLAG = '--server'
const XKB_ENV = [
  'XKB_DEFAULT_RULES',
  'XKB_DEFAULT_MODEL',
  'XKB_DEFAULT_LAYOUT',
  'XKB_DEFAULT_VARIANT',
  'XKB_DEFAULT_OPTIONS',
]
const SEAT_ENV = [
  'DOMINUX_SEAT',
  'XDG_SEAT',
  'DOMINUX_SEAT_CARDS',
  'DOMINUX_SEAT_OUTPUTS',
  'DOMINUX_SEAT_INPUTS',
  'DOMINUX_SEAT_AUTH_DIR',
  'DOMINUX_VT',
  'XDG_VTNR',
  'DOMINUX_VT_MODE',
  'DOMINUX_VT_ACTIVATE',
  'DOMINUX_DISPLAY',
  'DOMINUX_LEASE_FD',
  'DOMINUX_LEASE_SOCKET',
  'DOMINUX_SEAT_LEASE',
]
const read_env_map = (names) => Object.fromEntries(names.map((name) => [name, env(name)]))
const without_marker = (argv) => (argv[0] === SERVER_FLAG ? argv.slice(1) : argv),
  is_entry = (argv0) => String(argv0 ?? '').endsWith('src/main.js')
const display_scale = (
  state,
) => (state.view?.active === true ? Number(state.view.scale) || 1 : (Number(state.scale?.milli ?? 1000) || 1000) / 1000)
const install_xkb = async (state, config, log) => {
  const keyboard = await load_default_keyboard_file(),
    rmlvo = resolve_xkb(config, read_env_map(XKB_ENV), keyboard),
    session = await create_keyboard(rmlvo)
  install_keyboard(state, session)
  if (session.native === true) log.info('xkb', 'keymap loaded', { ...rmlvo, groups: session.model.groups })
  else log.warn('xkb', 'using builtin layout', { ...rmlvo, reason: session.reason })
  return session
}
const displayfd_reporter = (config, log) => {
  if (config.displayfd === null) return null
  const on_error = (error) => {
    log.error('displayfd', 'cannot report the chosen display; exiting', { error: error.message })
    exit(1)
  }
  return () => report_displayfd(config, config.display).catch(on_error)
}
const watch_maps = (state) => {
  const notify_mapped = state.hooks.drawables.notify_mapped
  state.hooks.drawables.notify_mapped = (target, window) => {
    target.boot?.ready?.()
    target.splash?.dismiss?.('map')
    return notify_mapped(target, window)
  }
}
const attach_splash = async (state, config, log) => {
  if (config.headless === true || config.splash === false || config.nosplash === true) return null
  const boot = create_boot(), feed = create_bootfeed({ boot, log: (message) => log.warn('bootfeed', message) })
  const askpass = create_askpass({ log: (message) => log.warn('askpass', message) })
  const on_dismiss = () => {
    feed.stop()
    show_cursor(state)
  }
  const assets = await load_splash_assets({
    boot,
    askpass,
    scale: display_scale(state),
    on_tick: (t) => feed.tick(t),
    on_dismiss,
  })
  const splash = create_splash({ state, assets })
  hide_cursor(state)
  state.boot = boot
  state.bootfeed = feed
  state.askpass = askpass
  state.splash = splash
  install_key_capture(state, splash)
  watch_maps(state)
  feed.start()
  return splash
}
const when_serving = (state, report) => {
  let running = state.running
  let reported = false
  Object.defineProperty(state, 'running', {
    get: () => running,
    set: (value) => {
      running = value
      if (value !== true || reported) return
      reported = true
      report()
    },
  })
}
const read_json = async (path) => {
  if (path === null) return null
  const text = await readFile(path, { encoding: 'utf8' }).catch(the_null)
  if (text === null) return null
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`dominux: ${path} is not valid JSON`)
  }
}
const load_auth = async (config, log) => {
  if (config.noauth === true || config.authFile === null) return null
  const bytes = await readFile(config.authFile).catch(the_null)
  if (bytes === null) {
    log.warn('auth', 'Xauthority not readable; only -noauth clients can connect', { path: config.authFile })
    return null
  }
  // readFile returns an arena-backed view; parse_xauth keeps subarrays, so copy
  // before releasing the view's arena slot.
  const entries = parse_xauth(Uint8Array.from(bytes))
  if (typeof bytes.release === 'function') bytes.release()
  return entries
}
const banner = (log, config) =>
  log.info('dominux', presentation(), {
    display: config.display,
    card: config.card,
    cards: config.cards,
    seat: config.seat,
    vt: config.vt,
    vtMode: config.vtMode,
    leaseFd: config.leaseFd,
  })
export async function main(argv) {
  const requested = config_path(without_marker(argv)), fileConfig = await read_json(requested ?? '/etc/dominux.json')
  const config = merge_config(fileConfig, without_marker(argv), read_env_map(SEAT_ENV))
  if (config.version === true) {
    console.log(presentation())
    return
  }
  if (config.help === true) {
    console.log(
      'dominux [flags] [:display]\n  -auth FILE  -noauth  -seat NAME  -card PATH  -cards LIST  -output NAME  -outputs LIST\n  -input LIST  -vt N  -vt-mode handover|seat|none  -no-auto-activate  -lease-fd N\n  -listen TRANSPORT  -nolisten TRANSPORT  -port N\n  -xkb-rules NAME  -xkb-model NAME  -xkb-layout NAME  -xkb-variant NAME  -xkb-options LIST\n  -headless  -nosplash  -displayfd N  -logfile PATH  -logverbose LEVEL  -config FILE',
    )
    return
  }
  const log = open_log(config.logLevel, config.logFile)
  config.noauth = config.noauth === true
  config.display = Number.isInteger(config.display) ? config.display : defaults().display
  if (config.displayfd !== null) config.display = await choose_display(config.display)
  banner(log, config)
  const state = create_state({ width: config.width ?? 1920, height: config.height ?? 1080, config })
  state.metrics = create_server_metrics({
    base: inspect_base(env, config.display),
    pid: await self_pid(),
    display: config.display,
    version: VERSION,
    phaseNames: PHASE_NAMES,
  })
  await install_xkb(state, config, log)
  state.xauthEntries = await load_auth(config, log)
  state.flushReadbacks = (target) => flush_readbacks(target)
  install_extensions(state)
  state.xsettings = create_xsettings({ state })
  const display = await open_display(config, state)
  state.screen.width = display.width
  state.screen.height = display.height
  state.screen.mmWidth = display.mmWidth
  state.screen.mmHeight = display.mmHeight
  state.scale = await read_display(config.displayFile ?? display_path())
  apply_view(state, display)
  const scale_control = create_scale_control({ state })
  await scale_control.start()
  state.scaleTick = () => scale_control.tick()
  await attach_splash(state, config, log)
  const report_display = displayfd_reporter(config, log)
  if (report_display !== null) when_serving(state, report_display)
  await serve(state, display, config)
}
export async function boot(argv = args().slice(1)) {
  try {
    await main(argv)
  } catch (error) {
    console.error(error?.stack ?? String(error))
    throw error
  }
}
if (is_entry(args()[0])) await boot()
