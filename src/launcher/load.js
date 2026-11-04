// load — run the enabled object sources and merge them into one catalog. The
// scanners are injected so a test can drive the whole wiring without a disk.
// The files and media sources share one memoised walk; the cache is only read
// when it is fresh, or skipped outright when a reindex is forced.

import { build_catalog, merge_objects } from './catalog.js'
import { read_catalog_cache, write_catalog_cache } from './cache.js'
import { scan_collections } from './catalogs/collections.js'
import { scan_desktop } from './catalogs/desktop.js'
import { catalog_walk, scan_files } from './catalogs/files.js'
import { scan_hosts } from './catalogs/hosts.js'
import { scan_media } from './catalogs/media.js'
import { scan_path } from './catalogs/path.js'
import { SOURCES } from './config.js'

const the_empty = () => []

export const DEFAULT_SCANNERS = Object.freeze({
  desktop: (config) => scan_desktop({ current: config.desktopEnv }),
  path: () => scan_path(),
  hosts: () => scan_hosts(),
  files: (config, context) => scan_files(config, { walk: context?.walk }),
  media: (config, context) => scan_media(config, { walk: context?.walk }),
  collections: () => scan_collections(),
})

const scan_context = (config) => {
  let pending = null
  const walk = () => {
    if (pending === null) pending = catalog_walk(config)
    return pending
  }
  return Object.freeze({ walk })
}

const run_scanner = (scanner, config, context) => {
  if (typeof scanner !== 'function') return Promise.resolve(the_empty())
  return Promise.resolve()
    .then(() => scanner(config, context))
    .catch(the_empty)
}

export const load_catalog = async (config, scanners = DEFAULT_SCANNERS) => {
  const context = scan_context(config)
  const enabled = SOURCES.filter((name) => config.sources[name] === true)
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

export const reindex = (config, options = {}) => load_catalog_cached(config, { ...options, force: true })
