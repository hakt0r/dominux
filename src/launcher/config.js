import { env } from 'rt:io'
const DEFAULT_TERMINAL = Object.freeze(['xterm']),
  DEFAULT_MAX_ROWS = 9,
  MIN_ROWS = 3,
  MAX_ROWS = 40,
  DEFAULT_DEPTH = 4,
  DEFAULT_LIMIT = 4000
export const SOURCES = Object.freeze(['desktop', 'path', 'hosts', 'files', 'media', 'collections'])
const home_of = (read_env) => read_env('HOME') ?? '/'
export const config_dir = (read_env = env) => `${read_env('XDG_CONFIG_HOME') ?? `${home_of(read_env)}/.config`}/dominux`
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
const files_of = (raw = {}) =>
  Object.freeze({
    depth: clamp(number_of(raw?.depth, DEFAULT_DEPTH), 0, 8),
    limit: clamp(number_of(raw?.limit, DEFAULT_LIMIT), 1, 20000),
  })
const dirs_of = (
  value,
) => (Array.isArray(value) ? Object.freeze(value.map(String).filter((entry) => entry !== '')) : null)
const sources_of = (raw = {}, options = {}) =>
  Object.freeze(
    Object.fromEntries(SOURCES.map((name) => [name, options.sources?.[name] ?? raw?.sources?.[name] !== false])),
  )
export const normalize_config = (raw = {}, options = {}) => {
  const source = raw ?? {}, terminal = list_of(source.terminal, DEFAULT_TERMINAL)
  return Object.freeze({
    sources: sources_of(source, options),
    terminal: terminal.length === 0 ? DEFAULT_TERMINAL : terminal,
    desktopEnv: list_of(source.desktopEnv, null),
    maxRows: clamp(Number(source.maxRows) || DEFAULT_MAX_ROWS, MIN_ROWS, MAX_ROWS),
    files: files_of(source.files),
    mediaDirs: dirs_of(source.mediaDirs),
    usagePath: typeof source.usagePath === 'string' && source.usagePath !== '' ? source.usagePath : usage_path(),
  })
}
export const sample_config = () =>
  `${
    JSON.stringify(
      {
        sources: Object.fromEntries(SOURCES.map((name) => [name, true])),
        terminal: ['xterm'],
        desktopEnv: null,
        maxRows: DEFAULT_MAX_ROWS,
        files: { depth: DEFAULT_DEPTH, limit: DEFAULT_LIMIT },
        mediaDirs: null,
      },
      null,
      2,
    )
  }\n`
