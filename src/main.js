// main — config, auth, state, backend, loop. Startup errors are fatal.

import { args } from 'rt:os'
import { readFile } from 'rt:io'
import { merge_config, config_path, defaults } from './config.js'
import { create_log } from './log.js'
import { create_state } from './server/state.js'
import { install_extensions } from './server/extensions.js'
import { display_path, read_display } from './display.js'
import { create_scale_control } from './server/scale.js'
import { create_xsettings } from './server/xsettings.js'
import { apply_view } from 'rt:x11/server/view.js'
import { parse_xauth } from 'rt:x11/server/protocol/xauth.js'
import { open_display } from './backend/display.js'
import { flush_readbacks } from './server/render_ops.js'
import { serve } from './server/loop.js'
import { presentation } from './version.js'

const SERVER_FLAG = '--server'

const as_null = () => null

const without_marker = (argv) => (argv[0] === SERVER_FLAG ? argv.slice(1) : argv)

const is_entry = (argv0) => String(argv0 ?? '').endsWith('src/main.js')

const read_json = async (path) => {
  if (path === null) return null
  const text = await readFile(path, { encoding: 'utf8' }).catch(as_null)
  if (text === null) return null
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`dominux: ${path} is not valid JSON`)
  }
}

const load_auth = async (config, log) => {
  if (config.noauth === true || config.authFile === null) return null
  const bytes = await readFile(config.authFile).catch(as_null)
  if (bytes === null) {
    log.warn('auth', 'Xauthority not readable; only -noauth clients can connect', { path: config.authFile })
    return null
  }
  return parse_xauth(bytes)
}

const banner = (log, config) => {
  log.info('dominux', presentation(), { display: config.display, card: config.card, seat: config.seat })
}

export async function main(argv) {
  const requested = config_path(without_marker(argv))
  const fileConfig = await read_json(requested ?? '/etc/dominux.json')
  const config = merge_config(fileConfig, without_marker(argv))

  if (config.version === true) {
    console.log(presentation())
    return
  }
  if (config.help === true) {
    console.log('dominux [flags] [:display]\n  -auth FILE  -noauth  -seat NAME  -card PATH  -output NAME\n  -listen TRANSPORT  -nolisten TRANSPORT  -port N  -input LIST\n  -headless  -displayfd N  -logfile PATH  -logverbose LEVEL  -config FILE')
    return
  }

  const log = create_log(config.logLevel)
  banner(log, config)
  config.noauth = config.noauth === true
  config.display = Number.isInteger(config.display) ? config.display : defaults().display

  const state = create_state({
    width: config.width ?? 1920,
    height: config.height ?? 1080,
    config,
  })
  state.xauthEntries = await load_auth(config, log)
  state.flushReadbacks = (target) => flush_readbacks(target)
  install_extensions(state)
  state.xsettings = create_xsettings({ state })

  const display = await open_display(config, state)
  state.screen.width = display.width
  state.screen.height = display.height
  state.screen.mmWidth = display.mmWidth
  state.screen.mmHeight = display.mmHeight
  state.scale = await read_display(display_path())
  apply_view(state, display)

  const scale_control = create_scale_control({ state })
  await scale_control.start()
  state.scaleTick = () => scale_control.tick()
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
