import { config_actions } from './actions.js'
import { parse, read_config, USAGE } from './cli.js'
import { catalog_path, config_path, normalize_config, sample_config } from './config.js'
import { create_command } from './command.js'
import { send_command } from './control.js'
import { launcher_document } from './document.js'
import { DEFAULT_SCANNERS, load_catalog_cached } from './load.js'
import { empty_registry, load_plugins } from './plugin.js'
import { run_resident } from './resident.js'
import { resolve_browse } from './scope.js'
import { create_session } from './session.js'
import { control_path_of } from './socket.js'
import { create_trace } from './trace.js'
import { run_surface, run_ui } from './ui.js'
import { create_usage, read_usage } from './usage.js'
import { view_height } from './view.js'
import { the_null } from '../async.js'
const RESCAN_MS = 5 * 60 * 1000
export { parse, read_config, resolve_browse, run_surface, run_ui, view_height }
const scanners_of = (registry) => ({ ...DEFAULT_SCANNERS, ...registry.scanners })
const actions_of = (config, registry) => Object.freeze([...config_actions(config.actions ?? []), ...registry.actions])
const offline = async ({ flags = {}, sources = {} } = {}) => {
  const raw = await read_config(config_path(flags.config)),
    base = normalize_config(raw, { sources }),
    registry = await load_plugins({ config: base }).catch(empty_registry),
    config = normalize_config(raw, { sources, pluginSources: registry.source_names })
  return { config, registry, scanners: scanners_of(registry), actions: actions_of(config, registry) }
}
const reindex_catalog = (flags, sources) =>
  offline({ flags, sources }).then(({ config, registry, scanners, actions }) =>
    load_catalog_cached(config, {
      cachePath: catalog_path(),
      force: true,
      scanners,
      actions,
      fingerprint: registry.fingerprint,
    })
  ).catch(the_null)
export const request_reindex = async (
  { flags = {}, config = {}, sources = {}, send = send_command, scan = null } = {},
) => {
  if (await send(control_path_of(flags), 'reindex')) return 'resident'
  const run_scan = scan ?? (() => reindex_catalog(flags, sources))
  const catalog = await run_scan(config)
  return catalog === null ? 'failed' : 'scanned'
}
const print_rows = (view, json) => {
  if (json) {
    console.log(JSON.stringify(view, null, 2))
    return
  }
  const pane = view.panes[view.stage]
  for (const [index, row] of pane.rows.entries()) {
    const marker = index === pane.cursor ? '>' : ' ', detail = row.detail === '' ? '' : `  ${row.detail}`
    console.log(`${marker} ${row.label}${detail}  [${row.kind}]`)
  }
  if (pane.rows.length === 0) console.log('(no matches)')
}
const print_query = async (flags, sources) => {
  const { config, registry, scanners, actions } = await offline({ flags, sources })
  const catalog = await load_catalog_cached(config, {
      cachePath: catalog_path(),
      scanners,
      actions,
      fingerprint: registry.fingerprint,
    }),
    usage_file = config.usagePath,
    usage = create_usage({ entries: await read_usage(usage_file) }),
    settings = Object.freeze({ config, plugins: registry.plugins }),
    command = create_command({ objects: catalog.objects, actions: catalog.actions, usage, settings })
  command.key({ type: 'query', text: flags.print })
  if (flags.html) console.log(launcher_document(command.view()))
  else print_rows(command.view(), flags.json)
  return 0
}
const run_webkit = async ({ flags, session, trace }) => {
  const command = session.command()
  if (flags.settings === true && typeof command.open_settings === 'function') command.open_settings()
  const refresh = session.refresh,
    fresh = session.store.status.peek().fresh === true
  const opened = await run_ui({
    command,
    config: session.store.config.peek(),
    save: session.save,
    refresh,
    refresh_initial: fresh !== true,
    configure: session.configure,
    operate: session.operate,
  })
  trace('webkit')
  if (!opened) {
    console.error('dominux launcher: the popup could not open (is WebKitGTK available?)')
    return 1
  }
  return 0
}
export const run = async (argv = [], { toggled = false } = {}) => {
  const { flags, sources } = parse(argv)
  if (flags.help) {
    console.log(USAGE)
    return 0
  }
  if (flags.dumpConfig) {
    console.log(sample_config().trimEnd())
    return 0
  }
  if ((flags.json || flags.html) && flags.print === null) flags.print = ''
  const trace = create_trace()
  const interactive = flags.print === null && flags.webkit !== true && flags.daemon !== true && flags.reindex !== true
  if (interactive && !toggled) {
    const verb = flags.settings === true ? 'settings' : 'toggle'
    if (await send_command(control_path_of(flags), verb)) {
      trace('toggled')
      return 0
    }
  }
  if (flags.reindex) {
    const outcome = await request_reindex({ flags, config: normalize_config({}, { sources }), sources })
    trace('reindex')
    return outcome === 'failed' ? 1 : 0
  }
  if (flags.print !== null) return print_query(flags, sources)
  const session = await create_session({
    flags,
    sources,
    interval_ms: RESCAN_MS,
  })
  for (const error of session.errors()) console.error(`dominux launcher: plugin ${error.path}: ${error.message}`)
  trace('catalog')
  try {
    if (flags.webkit) return await run_webkit({ flags, session, trace })
    const command = session.command()
    session.watch()
    return await run_resident({ command, session, flags, trace })
  } finally {
    session.dispose()
  }
}
