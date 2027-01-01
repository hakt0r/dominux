import { effect, signal } from 'rt:signals'
import { config_actions } from './actions.js'
import { catalog_path, config_key, config_path, normalize_config, usage_path, write_config } from './config.js'
import { create_command } from './command.js'
import { parse_json } from './json.js'
import { DEFAULT_SCANNERS } from './load.js'
import { empty_registry, load_plugins } from './plugin.js'
import { create_catalog_store, watch_file } from './store.js'
import { create_usage, read_usage, save_usage } from './usage.js'
import { as_false, as_true, noop, the_null } from '../async.js'
import { read_config } from './cli.js'
const scanners_of = (registry) => ({ ...DEFAULT_SCANNERS, ...registry.scanners })
const actions_of = (config, registry) => Object.freeze([...config_actions(config.actions ?? []), ...registry.actions])
const settings_of = (config, registry) => Object.freeze({ config, plugins: registry.plugins })
export const build_command = (catalog, usage, settings) =>
  create_command({ objects: catalog?.objects ?? [], actions: catalog?.actions ?? [], usage, settings })
const as_empty_registry = () => empty_registry()
const registry_of = (config, options = {}) =>
  load_plugins({ config, ...options }).then((registry) => registry ?? empty_registry(), as_empty_registry)
export const create_session = async (
  {
    flags = {},
    path = null,
    sources = {},
    interval_ms = 0,
    cache = catalog_path(),
    load_registry = registry_of,
  } = {},
) => {
  const config_file = path ?? config_path(flags.config)
  const raw = await read_config(config_file)
  const base = normalize_config(raw, { sources }),
    first = await load_registry(base)
  let registry = first, config = normalize_config(raw, { sources, pluginSources: registry.source_names })
  let store = create_catalog_store({
    config,
    cache_path: cache,
    scanners: scanners_of(registry),
    actions: actions_of(config, registry),
    fingerprint: registry.fingerprint,
    interval_ms,
    normalize: (value) => normalize_config(value, { sources, pluginSources: registry.source_names }),
  })
  let usage_file = config.usagePath ?? usage_path()
  const usage = create_usage({ entries: await read_usage(usage_file) })
  let bump = signal(0), reload_count = 0
  const save = () => save_usage(usage_file, usage.snapshot()).then(as_true, as_true)
  const settings = () => settings_of(store.config.peek(), registry)
  const command = () => build_command(store.catalog.peek(), usage, settings())
  const apply = async (values, { reload_plugins = false } = {}) => {
    const declared = normalize_config(values, { sources, pluginSources: registry.source_names })
    const dirs_changed = JSON.stringify(declared.plugins) !== JSON.stringify(store.config.peek().plugins)
    const next_registry = reload_plugins || dirs_changed
      ? await load_registry(declared, { bust: String(++reload_count) })
      : registry
    const next_config = normalize_config(values, { sources, pluginSources: next_registry.source_names })
    registry = next_registry
    usage_file = next_config.usagePath ?? usage_file
    const updated = await store.update_config(next_config, {
      scanners: scanners_of(registry),
      actions: actions_of(next_config, registry),
      fingerprint: registry.fingerprint,
    }).catch(the_null)
    return updated !== null
  }
  const configure = async (values) => {
    const applied = await apply(values)
    if (applied !== true) return false
    const written = await write_config(config_file, store.config.peek()).catch(as_false)
    return written === true
  }
  const reload = async () => {
    const fresh = await read_config(config_file)
    return apply(fresh, { reload_plugins: true })
  }
  const operate = async (verb) => {
    if (verb === 'reindex') {
      await store.rebuild({ force: true }).catch(the_null)
      return true
    }
    if (verb === 'reload') return reload()
    if (verb === 'usage-reset') {
      usage.clear()
      bump.value += 1
      return save()
    }
    return true
  }
  const subscribe = (notify) => {
    let last_catalog = store.catalog.peek(), last_config = store.config.peek(), last_bump = bump.peek()
    return effect(() => {
      const catalog = store.catalog.value, current_config = store.config.value, tick = bump.value
      if (catalog === last_catalog && current_config === last_config && tick === last_bump) return
      last_catalog = catalog
      last_config = current_config
      last_bump = tick
      notify(build_command(catalog, usage, settings_of(current_config, registry)))
    })
  }
  const refresh = async () => {
    const next = await store.revalidate().catch(the_null)
    return next === null ? null : build_command(next, usage, settings_of(store.config.peek(), registry))
  }
  const recheck = () => {
    store.revalidate().catch(noop)
    return Promise.resolve(null)
  }
  const reindex_command = async () => {
    await store.rebuild({ force: true }).catch(the_null)
    return null
  }
  let stop_watch = null
  const watch = () => {
    if (typeof stop_watch === 'function') return stop_watch
    stop_watch = watch_file(config_file, (text) => {
      const parsed = text === null || text === undefined || text === '' ? {} : parse_json(text),
        next = normalize_config(parsed ?? {}, { sources, pluginSources: registry.source_names })
      if (config_key(next) === config_key(store.config.peek())) return
      apply(parsed ?? {}).catch(noop)
    })
    if (typeof stop_watch !== 'function')
      console.error(`dominux launcher: cannot watch ${config_file}; use Reload Configuration`)
    return stop_watch
  }
  await store.start()
  return {
    store,
    usage,
    save,
    command,
    settings,
    configure,
    reload,
    operate,
    subscribe,
    refresh,
    recheck,
    reindex: reindex_command,
    watch,
    raw: () => raw,
    errors: () => registry.errors,
    dispose: () => {
      if (typeof stop_watch === 'function') stop_watch()
      stop_watch = null
      store.dispose()
    },
  }
}
