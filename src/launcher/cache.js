// cache — the scanned catalog on disk, so a cold launch skips the directory
// walk over every .desktop file, $PATH directory and ssh alias. A miss or a
// stale file is not an error: the sources are simply scanned again.

import { mkdir, readFile, writeFile } from 'rt:io'
import { valid_objects } from './model.js'

// 3: media files carry the `media` type (and id) from the files walk, so an
// older cache would shadow them with `file` records.
const CACHE_VERSION = 3
export const CACHE_TTL_MS = 15 * 60 * 1000
const the_null = () => null
const the_true = () => true
const the_false = () => false

const dirname = (path) => path.slice(0, Math.max(0, path.lastIndexOf('/')))

const parse_json = (text) => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

const shape_of = (config) =>
  JSON.stringify({
    sources: config.sources,
    desktopEnv: config.desktopEnv,
    files: config.files,
    mediaDirs: config.mediaDirs,
  })

const fresh = ({ at, shape }, now, ttl) => Number.isFinite(at) && at <= now && now - at <= ttl

export const read_catalog_cache = async (
  path,
  { config, now = Date.now, ttl = CACHE_TTL_MS, read = readFile } = {},
) => {
  const text = await read(path, { encoding: 'utf8' }).catch(the_null)
  const raw = text === null ? null : parse_json(text)
  if (raw === null || raw.version !== CACHE_VERSION || !Array.isArray(raw.objects)) return null
  if (shape_of(config ?? {}) !== raw.shape) return null
  if (!fresh(raw, Number(now()) || 0, ttl)) return null
  const objects = valid_objects(raw.objects)
  return objects.length === 0 ? null : objects
}

export const write_catalog_cache = async (
  path,
  objects,
  { config, now = Date.now, write = writeFile, make = mkdir } = {},
) => {
  const payload = { version: CACHE_VERSION, at: Number(now()) || 0, shape: shape_of(config ?? {}), objects }
  return make(dirname(path))
    .then(() => write(path, `${JSON.stringify(payload)}\n`))
    .then(the_true, the_false)
}
