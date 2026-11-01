// load — run the enabled object sources and merge them into one catalog. The
// scanners are injected so a test can drive the whole wiring without a disk.

import { build_catalog, merge_objects } from './catalog.js'
import { scan_desktop } from './catalogs/desktop.js'
import { scan_hosts } from './catalogs/hosts.js'
import { scan_path } from './catalogs/path.js'

const the_empty = () => []

export const DEFAULT_SCANNERS = Object.freeze({
  desktop: (config) => scan_desktop({ current: config.desktopEnv }),
  path: () => scan_path(),
  hosts: () => scan_hosts(),
})

export const load_catalog = async (config, scanners = DEFAULT_SCANNERS) => {
  const jobs = []
  if (config.sources.desktop) jobs.push(scanners.desktop(config))
  if (config.sources.path) jobs.push(scanners.path(config))
  if (config.sources.hosts) jobs.push(scanners.hosts(config))
  const lists = await Promise.all(jobs.map((job) => Promise.resolve(job).catch(the_empty)))
  return build_catalog(merge_objects(lists))
}
