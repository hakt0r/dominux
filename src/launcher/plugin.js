import { env, readDir, stat } from 'rt:io'
import { is_dir, name_of } from './catalogs/entries.js'
import { plugin_dir } from './config.js'
import { create_action } from './model.js'
import { as_empty_array, the_null } from '../async.js'
const PLUGIN_FILE = /\.(?:js|mjs)$/
const safe_id = (value) => String(value ?? '').trim().replace(/[^A-Za-z0-9._-]/g, '-')
const home_of = (read_env) => read_env('HOME') ?? '/'
const expand_home = (path, read_env) =>
  String(path).replace(/^\$HOME(?=\/|$)/, home_of(read_env)).replace(/^~(?=\/|$)/, home_of(read_env))
export const plugin_dirs = (config = {}, read_env = env) => {
  const declared = Array.isArray(config?.plugins?.dirs) ? config.plugins.dirs : []
  const expanded = declared.map((dir) => expand_home(dir, read_env)).filter((dir) => dir !== '')
  return [...new Set([plugin_dir(read_env), ...expanded])]
}
const file_url = (path, bust = '') =>
  `file://${String(path).split('/').map((part, at) => (at === 0 ? '' : encodeURIComponent(part))).join('/')}${
    bust === '' ? '' : `?v=${encodeURIComponent(bust)}`
  }`
const norm_source = (plugin_id, raw, at) => {
  if (raw === null || raw === undefined || typeof raw !== 'object' || typeof raw.scan !== 'function') return null
  const name = safe_id(raw.id ?? `source${at}`)
  if (name === '') return null
  return Object.freeze({
    id: `plugin:${plugin_id}:${name}`,
    label: String(raw.label ?? raw.id ?? name).trim() || name,
    scan: raw.scan,
  })
}
const norm_action = (plugin_id, raw) => {
  if (raw === null || raw === undefined || typeof raw !== 'object' || raw.id === undefined) return null
  const id = safe_id(raw.id)
  if (id === '') return null
  return create_action({ ...raw, id: id.startsWith('plugin:') ? id : `plugin:${plugin_id}:${id}` })
}
export const normalize_plugin = (raw, { path = '', fallback_id = '' } = {}) => {
  const source = raw?.plugin ?? raw?.default ?? raw
  if (source === null || source === undefined || typeof source !== 'object') return null
  const declared = source.id !== undefined || source.name !== undefined || source.label !== undefined ||
    Array.isArray(source.sources) || Array.isArray(source.actions)
  if (!declared) return null
  const id = safe_id(source.id ?? source.name ?? fallback_id)
  if (id === '') return null
  const sources = (Array.isArray(source.sources) ? source.sources : [])
      .map((entry, at) => norm_source(id, entry, at))
      .filter((entry) => entry !== null),
    actions = (Array.isArray(source.actions) ? source.actions : [])
      .map((entry) => norm_action(id, entry))
      .filter((entry) => entry !== null)
  return Object.freeze({
    id,
    label: String(source.label ?? source.name ?? id).trim() || id,
    path: String(path),
    sources: Object.freeze(sources),
    actions: Object.freeze(actions),
  })
}
export const create_plugin_registry = (plugins = [], errors = []) => {
  const list = Object.freeze([...plugins]),
    sources = list.flatMap((plugin) => plugin.sources.map((source) => ({ ...source, plugin: plugin.id })))
  return Object.freeze({
    plugins: list,
    source_names: Object.freeze([...new Set(sources.map((source) => source.id))]),
    sources: Object.freeze(sources),
    scanners: Object.freeze(Object.fromEntries(sources.map((source) => [source.id, source.scan]))),
    actions: Object.freeze(list.flatMap((plugin) => plugin.actions)),
    errors: Object.freeze([...errors]),
    fingerprint: JSON.stringify(
      list.map((plugin) => ({ id: plugin.id, path: plugin.path, stamp: plugin.stamp ?? '' })),
    ),
  })
}
export const empty_registry = () => create_plugin_registry()
const discover = async (dirs, list) => {
  const found = new Map()
  for (const dir of dirs) {
    for (const entry of await Promise.resolve().then(() => list(dir)).catch(as_empty_array)) {
      const name = name_of(entry)
      if (name === '' || name.startsWith('.') || is_dir(entry) || !PLUGIN_FILE.test(name)) continue
      const path = typeof entry === 'string' ? `${dir}/${name}` : String(entry.path ?? `${dir}/${name}`)
      if (!found.has(path)) found.set(path, name)
    }
  }
  return [...found.entries()].sort(([left], [right]) => left.localeCompare(right))
}
const stem_of = (name) => String(name).replace(PLUGIN_FILE, '')
const loaded_of = (module) => ({ module })
const failed_of = (error) => ({ error })
const imported = (load, path, bust) =>
  Promise.resolve().then(() => load(file_url(path, bust))).then(loaded_of, failed_of)
export const load_plugins = async (
  {
    config = {},
    dirs = plugin_dirs(config),
    disabled = config?.plugins?.disabled ?? [],
    list = readDir,
    inspect = stat,
    load = (url) => import(url),
    bust = '',
  } = {},
) => {
  const skip = new Set((Array.isArray(disabled) ? disabled : []).map(safe_id)),
    files = await discover(dirs, list),
    plugins = [],
    errors = [],
    seen = new Set()
  for (const [path, name] of files) {
    if (skip.has(safe_id(stem_of(name)))) continue
    const result = await imported(load, path, bust)
    if (result.error !== undefined) {
      errors.push(Object.freeze({ path, message: result.error?.message ?? String(result.error) }))
      continue
    }
    const plugin = normalize_plugin(result.module, { path, fallback_id: stem_of(name) })
    if (plugin === null) {
      errors.push(Object.freeze({ path, message: 'the module exports no plugin descriptor' }))
      continue
    }
    if (skip.has(plugin.id) || seen.has(plugin.id)) continue
    seen.add(plugin.id)
    const info = await Promise.resolve().then(() => inspect(path)).catch(the_null)
    const stamp = info === null ? '' : `${Number(info.mtime) || 0}:${Number(info.size) || 0}`
    plugins.push(Object.freeze({ ...plugin, stamp }))
  }
  return create_plugin_registry(plugins, errors)
}
