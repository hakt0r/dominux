import { build_catalog, merge_objects } from './catalog.js'
import { CACHE_TTL_MS, read_catalog_cache, write_catalog_cache } from './cache.js'
import { scan_collections } from './catalogs/collections.js'
import { scan_desktop } from './catalogs/desktop.js'
import { catalog_walk, scan_files } from './catalogs/files.js'
import { scan_hosts } from './catalogs/hosts.js'
import { scan_media } from './catalogs/media.js'
import { scan_path } from './catalogs/path.js'
import { SOURCES } from './config.js'
import { as_empty_array } from '../async.js'
const DEFAULT_SCANNERS = Object.freeze({
  desktop: (config) => scan_desktop({ current: config.desktopEnv }),
  path: () => scan_path(),
  hosts: () => scan_hosts(),
  files: (config, context) => scan_files(config, { walk: context?.walk }),
  media: (config, context) => scan_media(config, { walk: context?.walk }),
  collections: () => scan_collections(),
})
const scan_context = (config) => {
  let pending = null
  return Object.freeze({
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
export const load_catalog = async (config, scanners = DEFAULT_SCANNERS) => {
  const context = scan_context(config), enabled = SOURCES.filter((name) => config.sources[name] === true)
  const lists = await Promise.all(enabled.map((name) => run_scanner(scanners[name], config, context)))
  return build_catalog(merge_objects(lists))
}
export const load_catalog_cached = async (config, { cachePath = null, now, ttl, scanners, force = false } = {}) => {
  const cached = cachePath === null || force ? null : await read_catalog_cache(cachePath, { config, now, ttl })
  if (cached !== null) return build_catalog(cached)
  const catalog = await load_catalog(config, scanners)
  if (cachePath !== null) await write_catalog_cache(cachePath, catalog.objects, { config, now })
  return catalog
}
export const load_catalog_snapshot = async (
  config,
  { cachePath = null, now, read, ttl = CACHE_TTL_MS } = {},
) => {
  if (cachePath === null) return null
  const fresh = await read_catalog_cache(cachePath, { config, now, read, ttl })
  if (fresh !== null) return { catalog: build_catalog(fresh), fresh: true }
  const stale = await read_catalog_cache(cachePath, { config, now, read, ttl: Number.POSITIVE_INFINITY })
  return stale === null ? null : { catalog: build_catalog(stale), fresh: false }
}
export const reindex = (config, options = {}) => load_catalog_cached(config, { ...options, force: true })
