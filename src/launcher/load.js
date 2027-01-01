import { build_catalog, merge_objects } from './catalog.js'
import { CACHE_TTL_MS, read_catalog_cache, write_catalog_cache } from './cache.js'
import { scan_collections } from './catalogs/collections.js'
import { scan_desktop } from './catalogs/desktop.js'
import { catalog_walk, scan_files } from './catalogs/files.js'
import { scan_hosts } from './catalogs/hosts.js'
import { scan_media } from './catalogs/media.js'
import { scan_path } from './catalogs/path.js'
import { scan_system } from './system.js'
import { SOURCES } from './config.js'
import { as_empty_array } from '../async.js'
export const DEFAULT_SCANNERS = Object.freeze({
  desktop: (config) => scan_desktop({ current: config.desktopEnv }),
  path: () => scan_path(),
  hosts: () => scan_hosts(),
  files: (config, context) => scan_files(config, { walk: context?.walk }),
  media: (config, context) => scan_media(config, { walk: context?.walk }),
  collections: () => scan_collections(),
  system: () => scan_system(),
})
export const scan_context = (config) => {
  let pending = null
  return Object.freeze({
    config,
    walk: () => {
      pending ??= catalog_walk(config)
      return pending
    },
  })
}
const run_scanner = (scanner, config, context) =>
  typeof scanner === 'function'
    ? Promise.resolve().then(() => scanner(config, context)).catch(as_empty_array)
    : Promise.resolve(as_empty_array())
const enabled_scanners = (config, scanners) => {
  const declared = scanners ?? DEFAULT_SCANNERS,
    builtin = SOURCES.filter((name) => typeof declared[name] === 'function' && config?.sources?.[name] !== false),
    extra = Object.keys(declared)
      .filter((name) =>
        !SOURCES.includes(name) && typeof declared[name] === 'function' && config?.sources?.[name] !== false
      )
      .sort()
  return [...builtin, ...extra]
}
export const load_catalog = async (config, scanners = DEFAULT_SCANNERS, actions = []) => {
  const context = scan_context(config),
    names = enabled_scanners(config, scanners),
    lists = await Promise.all(names.map((name) => run_scanner(scanners[name], config, context)))
  return build_catalog(merge_objects(lists), actions)
}
export const load_catalog_cached = async (
  config,
  { cachePath = null, now, ttl, scanners, force = false, actions = [], fingerprint = null } = {},
) => {
  const cached = cachePath === null || force
    ? null
    : await read_catalog_cache(cachePath, { config, now, ttl, fingerprint })
  if (cached !== null) return build_catalog(cached, actions)
  const catalog = await load_catalog(config, scanners, actions)
  if (cachePath !== null) await write_catalog_cache(cachePath, catalog.objects, { config, now, fingerprint })
  return catalog
}
export const load_catalog_snapshot = async (
  config,
  { cachePath = null, now, read, ttl = CACHE_TTL_MS, actions = [], fingerprint = null } = {},
) => {
  if (cachePath === null) return null
  const fresh = await read_catalog_cache(cachePath, { config, now, read, ttl, fingerprint })
  if (fresh !== null) return { catalog: build_catalog(fresh, actions), fresh: true }
  const stale = await read_catalog_cache(cachePath, {
    config,
    now,
    read,
    ttl: Number.POSITIVE_INFINITY,
    fingerprint,
  })
  return stale === null ? null : { catalog: build_catalog(stale, actions), fresh: false }
}
export const reindex = (config, options = {}) => load_catalog_cached(config, { ...options, force: true })
