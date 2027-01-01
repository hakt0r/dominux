import { env, mkdir, readFile, writeFile } from 'rt:io'
import { as_false, as_true, the_null } from '../async.js'
import { parse_json } from './json.js'
const DEFAULT_TERMINAL = Object.freeze(['xterm']),
  DEFAULT_MAX_ROWS = 9,
  MIN_ROWS = 3,
  MAX_ROWS = 40,
  DEFAULT_DEPTH = 4,
  DEFAULT_LIMIT = 4000
export const SOURCES = Object.freeze(['desktop', 'path', 'hosts', 'files', 'media', 'collections', 'system'])
const home_of = (read_env) => read_env('HOME') ?? '/'
const dirname = (path) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
export const config_dir = (read_env = env) => `${read_env('XDG_CONFIG_HOME') ?? `${home_of(read_env)}/.config`}/dominux`
export const plugin_dir = (read_env = env) => `${config_dir(read_env)}/plugins`
export const state_dir = (read_env = env) =>
  `${read_env('XDG_STATE_HOME') ?? `${home_of(read_env)}/.local/state`}/dominux`
export const cache_dir = (read_env = env) => `${read_env('XDG_CACHE_HOME') || `${home_of(read_env)}/.cache`}/dominux`
export const catalog_path = (read_env = env) => `${cache_dir(read_env)}/catalog.json`
export const runtime_dir = (read_env = env) => read_env('XDG_RUNTIME_DIR') || '/tmp'
export const control_path = (tag = '0', read_env = env) => `${runtime_dir(read_env)}/dominux/launcher-${tag}`
export const config_path = (file = null, read_env = env) => file ?? `${config_dir(read_env)}/launcher.json`
export const usage_path = (read_env = env) => `${state_dir(read_env)}/launcher-usage.json`
const clamp = (value, low, high) => Math.max(low, Math.min(value, high))
const number_of = (value, fallback) => {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}
const list_of = (value, fallback) =>
  Array.isArray(value) && value.length > 0 ? Object.freeze(value.map(String).filter((entry) => entry !== '')) : fallback
const strings_of = (value) =>
  Object.freeze(Array.isArray(value) ? value.map(String).filter((entry) => entry !== '') : [])
const files_of = (raw = {}) =>
  Object.freeze({
    depth: clamp(number_of(raw?.depth, DEFAULT_DEPTH), 0, 8),
    limit: clamp(number_of(raw?.limit, DEFAULT_LIMIT), 1, 20000),
  })
const dirs_of = (
  value,
) => (Array.isArray(value) ? Object.freeze(value.map(String).filter((entry) => entry !== '')) : null)
const plugins_of = (raw = {}) =>
  Object.freeze({
    dirs: strings_of(raw?.dirs),
    disabled: strings_of(raw?.disabled),
  })
const action_of = (raw) =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? Object.freeze({ ...raw }) : null
const actions_of = (value) =>
  Object.freeze((Array.isArray(value) ? value.map(action_of).filter((entry) => entry !== null) : []))
const sources_of = (raw = {}, options = {}) => {
  const declared = raw?.sources !== null && typeof raw?.sources === 'object' ? raw.sources : {},
    plugin = Array.isArray(options.pluginSources) ? options.pluginSources : null,
    extra = Object.keys(declared).filter((name) =>
      plugin === null || !name.startsWith('plugin:') || plugin.includes(name)
    ),
    names = [...new Set([...SOURCES, ...(plugin ?? []), ...extra])]
  return Object.freeze(
    Object.fromEntries(
      names.map((name) => [name, options.sources?.[name] ?? declared?.[name] !== false]),
    ),
  )
}
export const normalize_config = (raw = {}, options = {}) => {
  const source = raw ?? {}, terminal = list_of(source.terminal, DEFAULT_TERMINAL)
  return Object.freeze({
    sources: sources_of(source, options),
    terminal: terminal.length === 0 ? DEFAULT_TERMINAL : terminal,
    desktopEnv: list_of(source.desktopEnv, null),
    maxRows: clamp(Number(source.maxRows) || DEFAULT_MAX_ROWS, MIN_ROWS, MAX_ROWS),
    files: files_of(source.files),
    mediaDirs: dirs_of(source.mediaDirs),
    plugins: plugins_of(source.plugins),
    actions: actions_of(source.actions),
    usagePath: typeof source.usagePath === 'string' && source.usagePath !== '' ? source.usagePath : usage_path(),
  })
}
export const serialize_config = (config = {}) => ({
  sources: { ...(config.sources ?? {}) },
  terminal: [...(config.terminal ?? DEFAULT_TERMINAL)],
  desktopEnv: config.desktopEnv === null || config.desktopEnv === undefined ? null : [...config.desktopEnv],
  maxRows: number_of(config.maxRows, DEFAULT_MAX_ROWS),
  files: { depth: config.files?.depth ?? DEFAULT_DEPTH, limit: config.files?.limit ?? DEFAULT_LIMIT },
  mediaDirs: config.mediaDirs === null || config.mediaDirs === undefined ? null : [...config.mediaDirs],
  plugins: { dirs: [...(config.plugins?.dirs ?? [])], disabled: [...(config.plugins?.disabled ?? [])] },
  actions: [...(config.actions ?? [])],
})
export const config_key = (config) =>
  JSON.stringify({ ...serialize_config(config), usagePath: config?.usagePath ?? null })
export const sample_config = () => `${JSON.stringify(serialize_config(normalize_config({})), null, 2)}\n`
export const write_config = async (
  path,
  config,
  { write = writeFile, make = mkdir, read = readFile } = {},
) => {
  const text = await read(path, { encoding: 'utf8' }).catch(the_null),
    parsed = text === null ? null : parse_json(text),
    base = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {},
    next = { ...base, ...serialize_config(config) }
  return make(dirname(path))
    .then(() => write(path, `${JSON.stringify(next, null, 2)}\n`))
    .then(as_true, as_false)
}
