// main — config, auth, state, backend, loop. Startup errors are fatal.

import { args } from 'rt:os'
import { readFile } from 'rt:io'
import { merge_config, config_path, defaults } from './config.js'
import { create_log } from './log.js'
import { create_state } from './server/state.js'
import { install_extensions } from './server/extensions.js'
import { parse_xauth } from './protocol/xauth.js'
import { open_display } from './backend/display.js'
import { flush_readbacks } from './server/render_ops.js'
import { serve } from './server/loop.js'
import { presentation } from './version.js'

const as_null = () => null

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

export async function main() {
  const [, ...argv] = args()
  const requested = config_path(argv)
  const fileConfig = await read_json(requested ?? '/etc/dominux.json')
  const config = merge_config(fileConfig, argv)

  if (config.version === true) {
    console.log(presentation())
    return
  }
  if (config.help === true) {
    console.log('dominux [flags] [:display]\n  -auth FILE  -noauth  -seat NAME  -card PATH  -output NAME\n  -headless  -displayfd N  -logfile PATH  -logverbose LEVEL  -config FILE')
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

  const display = await open_display(config, state)
  state.screen.width = display.width
  state.screen.height = display.height
  state.screen.mmWidth = display.mmWidth
  state.screen.mmHeight = display.mmHeight
  await serve(state, display, config)
}

try {
  await main()
} catch (error) {
  console.error(error?.stack ?? String(error))
  throw error
}
