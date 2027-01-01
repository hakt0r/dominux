import { mkdir, readFile, writeFile } from 'rt:io'
import { valid_objects } from './model.js'
import { as_false, as_true, the_null } from '../async.js'
import { parse_json } from './json.js'
const CACHE_VERSION = 4
export const CACHE_TTL_MS = 15 * 60 * 1000
const dirname = (path) => path.slice(0, Math.max(0, path.lastIndexOf('/')))

const shape_of = (config, fingerprint = null) =>
  JSON.stringify({
    sources: config.sources,
    desktopEnv: config.desktopEnv,
    files: config.files,
    mediaDirs: config.mediaDirs,
    plugins: config.plugins,
    fingerprint,
  })
export const read_catalog_cache = async (
  path,
  { config, now = Date.now, ttl = CACHE_TTL_MS, read = readFile, fingerprint = null } = {},
) => {
  const text = await read(path, { encoding: 'utf8' }).catch(the_null), raw = text === null ? null : parse_json(text)
  if (raw === null || raw.version !== CACHE_VERSION || !Array.isArray(raw.objects)) return null
  if (shape_of(config ?? {}, fingerprint) !== raw.shape) return null
  const at = Number(now()) || 0
  if (!Number.isFinite(raw.at) || raw.at > at || at - raw.at > ttl) return null
  const objects = valid_objects(raw.objects)
  return objects.length === 0 ? null : objects
}
export const write_catalog_cache = async (
  path,
  objects,
  { config, now = Date.now, write = writeFile, make = mkdir, fingerprint = null } = {},
) => {
  const payload = {
    version: CACHE_VERSION,
    at: Number(now()) || 0,
    shape: shape_of(config ?? {}, fingerprint),
    objects,
  }
  return make(dirname(path)).then(() => write(path, `${JSON.stringify(payload)}\n`)).then(as_true, as_false)
}
