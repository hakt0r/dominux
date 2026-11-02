// main — the launcher entry point. The window is drawn by paint.js into our own
// X11 surface; `--webkit` draws the same view model in the HTML popup instead.
// `--print`/`--json`/`--html` replay one query without a display at all.

import { env, readFile } from 'rt:io'
import { create_typeface } from '../bar/typeface.js'
import { create_command } from './command.js'
import {
  catalog_path,
  config_path,
  control_path,
  normalize_config,
  sample_config,
  usage_path,
} from './config.js'
import { open_control, send_command } from './control.js'
import { apply_script, launcher_document } from './document.js'
import { perform as perform_exec } from './exec.js'
import { key_event } from './keys.js'
import { load_catalog, load_catalog_cached } from './load.js'
import {
  create_painter,
  FIELD_HEIGHT,
  FOOTER_HEIGHT,
  HEADER_HEIGHT,
  ROW_HEIGHT,
} from './paint.js'
import { open_surface } from './surface.js'
import { create_trace } from './trace.js'
import { create_usage, read_usage, save_usage } from './usage.js'
import { run_warm } from './warm.js'

const WIDTH = 760
const MAX_HEIGHT = 560
const MIN_HEIGHT = 180
const POLL_MS = 1
const POPUP_POLL_MS = 4
const the_null = () => null
const the_true = () => true
const the_error = (error) => error

const USAGE = `dominux launcher — search applications, commands and ssh hosts

usage: dominux launcher [flags]

  --print [QUERY]   run one query and print the ranked rows, then exit
  --json            print the whole view model as JSON
  --html            print the page document for the --print query, then exit
  --dump-config     print the default launcher.json
  --config FILE     read a different config file
  --display N       display to connect to (default $DISPLAY, else :0)
  --socket PATH     X11 unix socket path instead of a display number
  --webkit          draw in the WebKit popup instead of the native surface
  --daemon          stay resident with the window prewarmed and hidden
  --no-desktop      skip .desktop entries
  --no-path         skip $PATH executables
  --no-hosts        skip ~/.ssh/config hosts
  --help            this text

type a fragment, Enter runs, Tab walks into the verbs and then their argument,
Escape closes. A plain invocation toggles an already-resident launcher.`

const socket_of = (display) => {
  const match = /^:(\d+)/.exec(String(display ?? ''))
  if (match !== null) return `/tmp/.X11-unix/X${match[1]}`
  return String(display ?? '').includes('/') ? String(display) : null
}

export const parse = (argv = []) => {
  const flags = {
    help: false,
    dumpConfig: false,
    json: false,
    html: false,
    webkit: false,
    daemon: false,
    config: null,
    display: null,
    socket: null,
    print: null,
  }
  const sources = {}
  for (let index = 0; index < argv.length; index += 1) {
    const arg = String(argv[index])
    const value = argv[index + 1]
    if (arg === '--help' || arg === '-h') flags.help = true
    else if (arg === '--dump-config') flags.dumpConfig = true
    else if (arg === '--json') flags.json = true
    else if (arg === '--html') flags.html = true
    else if (arg === '--webkit') flags.webkit = true
    else if (arg === '--daemon') flags.daemon = true
    else if (arg === '--no-desktop') sources.desktop = false
    else if (arg === '--no-path') sources.path = false
    else if (arg === '--no-hosts') sources.hosts = false
    else if (arg === '--config') {
      flags.config = value ?? null
      index += 1
    } else if (arg === '--display' || arg === '-d') {
      flags.display = value ?? null
      index += 1
    } else if (arg === '--socket') {
      flags.socket = value ?? null
      index += 1
    } else if (arg === '--print') {
      const takes_value = value !== undefined && !String(value).startsWith('-')
      flags.print = takes_value ? String(value) : ''
      if (takes_value) index += 1
    }
  }
  return { flags, sources }
}

const parse_json = (text) => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export const read_config = async (path) => {
  const text = await readFile(path, { encoding: 'utf8' }).catch(the_null)
  if (text === null) return {}
  return parse_json(text) ?? {}
}

export const view_height = (view = {}) => {
  const panes = Array.isArray(view.panes) ? view.panes : []
  let height = HEADER_HEIGHT + FOOTER_HEIGHT
  for (const pane of panes) {
    if (pane.open !== true) continue
    height += FIELD_HEIGHT
    if (pane.active === true) height += (pane.rows ?? []).length * ROW_HEIGHT
  }
  return Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, height))
}

const print_rows = (view, json) => {
  if (json) {
    console.log(JSON.stringify(view, null, 2))
    return
  }
  const pane = view.panes[view.stage]
  for (const [index, row] of pane.rows.entries()) {
    const marker = index === pane.cursor ? '>' : ' '
    const detail = row.detail === '' ? '' : `  ${row.detail}`
    console.log(`${marker} ${row.label}${detail}  [${row.kind}]`)
  }
  if (pane.rows.length === 0) console.log('(no matches)')
}

const perform_effect = (effect, config) => perform_exec(effect, { terminal: config.terminal })

export const run_surface = async ({
  command,
  surface,
  painter,
  config = {},
  perform = (effect) => perform_effect(effect, config),
  save = the_true,
  should_stop = () => false,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) => {
  let open = true
  const draw = async () => {
    await surface.present(painter.paint(command.view()))
  }
  const shutdown = () => {
    open = false
  }
  const apply = async (event) => {
    const outcome = command.key(event)
    if (outcome.effect === null) {
      if (outcome.changed) await draw()
      return
    }
    shutdown()
    if (outcome.effect.type !== 'run') return
    await save()
    await perform(outcome.effect)
  }

  await draw()
  while (open && !should_stop()) {
    const messages = await surface.pump()
    if (messages.length === 0) {
      await sleep(POLL_MS)
      continue
    }
    for (const message of messages) {
      if (message.type === 'key') {
        const event = key_event(message)
        if (event !== null) await apply(event)
      } else if (message.type === 12 || message.type === 0) {
        await draw()
      }
      if (!open) break
    }
  }
  return true
}

const close_popup = async (handle) => {
  await handle.grab(false)
  await handle.close()
}

export const run_ui = async ({
  command,
  config = {},
  popup = null,
  perform = (effect) => perform_effect(effect, config),
  save = the_true,
  should_stop = () => false,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) => {
  const opener = popup ?? (await import('../tray/popup.js')).create_popup()
  const first = command.view()
  const handle = await opener.open({
    document: launcher_document(first),
    x: -1,
    y: -1,
    width: WIDTH,
    height: view_height(first),
  })
  if (handle === null) return false
  await handle.grab(true)

  let closed = false
  const shutdown = async () => {
    if (closed) return
    closed = true
    await close_popup(handle)
  }
  const push = async () => {
    const view = command.view()
    const written = await handle.eval(apply_script(view))
    if (written === false) await handle.update(launcher_document(view))
  }
  const apply = async (event) => {
    const outcome = command.key(event)
    if (outcome.effect === null) {
      if (outcome.changed) await push()
      return false
    }
    if (outcome.effect.type === 'run') {
      await save()
      await shutdown()
      await perform(outcome.effect)
      return true
    }
    await shutdown()
    return true
  }

  while (!should_stop() && (await handle.alive())) {
    const message = await handle.poll()
    if (message === null) {
      await sleep(POPUP_POLL_MS)
      continue
    }
    if (message.type === 'key') {
      const event = key_event(message)
      if (event !== null && (await apply(event))) return true
      continue
    }
    if (message.type === 'select') {
      if (await apply({ type: 'select', index: Number(message.index) || 0 })) return true
      continue
    }
    if (message.type === 'run') {
      if (await apply({ type: 'run' })) return true
      continue
    }
    if (message.type === 'dismiss') break
  }
  await shutdown()
  return true
}

const surface_socket = (flags) => flags.socket ?? socket_of(flags.display) ?? socket_of(env('DISPLAY')) ?? '/tmp/.X11-unix/X0'

const tag_of = (socket) => String(socket).slice(String(socket).lastIndexOf('/') + 1).replace(/[^0-9A-Za-z]/g, '_')

export const run_resident = async ({ command, usage, config, flags, save, trace = () => {} }) => {
  const socket = surface_socket(flags)
  const height = view_height(command.view())
  const surface = await open_surface({ socket, width: WIDTH, height, visible: false }).catch(the_null)
  if (surface === null) {
    console.error('dominux launcher: cannot open an X11 window (is $DISPLAY running?)')
    return 1
  }
  trace('surface')
  const control = await open_control(control_path(tag_of(socket))).catch(the_null)
  if (control === null) return run_once({ command, surface, config, save, trace })
  const refresh = async () => {
    const next = await load_catalog(config).catch(the_null)
    return next === null ? null : create_command({ objects: next.objects, actions: next.actions, usage })
  }
  const typeface = await create_typeface({ height: 24 })
  const small = await create_typeface({ height: 20 })
  trace(typeface === null ? 'font bitmap' : 'font truetype')
  const painter = create_painter({ width: WIDTH, height, typeface, small })
  trace('painter')
  const failure = await run_warm({
    command,
    surface,
    painter,
    control,
    refresh,
    visible: flags.daemon !== true,
    perform: (effect) => perform_effect(effect, config),
    save,
    trace,
  }).catch(the_error)
  if (failure instanceof Error) console.error(`dominux launcher: ${failure.message}`)
  await control.close()
  return 0
}

const run_once = async ({ command, surface, config, save, trace }) => {
  const typeface = await create_typeface({ height: 24 })
  const small = await create_typeface({ height: 20 })
  const painter = create_painter({ width: WIDTH, height: surface.height, typeface, small })
  trace('painter')
  await surface.grab()
  await run_surface({ command, surface, painter, config, save })
  await surface.close()
  return 0
}

export const run = async (argv = []) => {
  const { flags, sources } = parse(argv)
  if (flags.help) {
    console.log(USAGE)
    return 0
  }
  if (flags.dumpConfig) {
    console.log(sample_config().trimEnd())
    return 0
  }
  if (flags.json && flags.print === null) flags.print = ''
  if (flags.html && flags.print === null) flags.print = ''
  const trace = create_trace()
  const socket = surface_socket(flags)
  const interactive = flags.print === null && flags.webkit !== true && flags.daemon !== true
  if (interactive && (await send_command(control_path(tag_of(socket)), 'toggle'))) {
    trace('toggled')
    return 0
  }
  const config = normalize_config(await read_config(config_path(flags.config)), { sources })
  const catalog = await load_catalog_cached(config, { cachePath: catalog_path() })
  trace('catalog')
  const usage = create_usage({ entries: await read_usage(config.usagePath ?? usage_path()) })
  const command = create_command({ objects: catalog.objects, actions: catalog.actions, usage })
  const save = () => save_usage(config.usagePath ?? usage_path(), usage.snapshot()).then(the_true, the_true)

  if (flags.print !== null) {
    command.key({ type: 'query', text: flags.print })
    if (flags.html) console.log(launcher_document(command.view()))
    else print_rows(command.view(), flags.json)
    return 0
  }

  if (flags.webkit) {
    const opened = await run_ui({ command, config, save })
    if (!opened) {
      console.error('dominux launcher: the popup could not open (is WebKitGTK available?)')
      return 1
    }
    return 0
  }

  return run_resident({ command, usage, config, flags, save, trace })
}
