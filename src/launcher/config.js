// config — the launcher's knobs and XDG paths. Defaults are explicit so a
// missing or broken file still starts a useful launcher.

import { env } from 'rt:io'

const DEFAULT_TERMINAL = Object.freeze(['xterm'])
const DEFAULT_MAX_ROWS = 9
const MIN_ROWS = 3
const MAX_ROWS = 40
const DEFAULT_DEPTH = 4
const DEFAULT_LIMIT = 4000
const MIN_DEPTH = 0
const MAX_DEPTH = 8
const MIN_LIMIT = 1
const MAX_LIMIT = 20000
export const SOURCES = Object.freeze(['desktop', 'path', 'hosts', 'files', 'media', 'collections'])

const home_of = (read_env) => read_env('HOME') ?? '/'

export const config_dir = (read_env = env) =>
  `${read_env('XDG_CONFIG_HOME') ?? `${home_of(read_env)}/.config`}/dominux`

export const state_dir = (read_env = env) =>
  `${read_env('XDG_STATE_HOME') ?? `${home_of(read_env)}/.local/state`}/dominux`

export const cache_dir = (read_env = env) =>
  `${read_env('XDG_CACHE_HOME') || `${home_of(read_env)}/.cache`}/dominux`

export const catalog_path = (read_env = env) => `${cache_dir(read_env)}/catalog.json`

export const runtime_dir = (read_env = env) => read_env('XDG_RUNTIME_DIR') || '/tmp'

export const control_path = (tag = '0', read_env = env) =>
  `${runtime_dir(read_env)}/dominux/launcher-${tag}`

export const config_path = (file = null, read_env = env) => file ?? `${config_dir(read_env)}/launcher.json`

export const usage_path = (read_env = env) => `${state_dir(read_env)}/launcher-usage.json`

const clamp = (value, low, high) => Math.max(low, Math.min(value, high))

const number_of = (value, fallback) => {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

const files_of = (raw = {}) =>
  Object.freeze({
    depth: clamp(number_of(raw?.depth, DEFAULT_DEPTH), MIN_DEPTH, MAX_DEPTH),
    limit: clamp(number_of(raw?.limit, DEFAULT_LIMIT), MIN_LIMIT, MAX_LIMIT),
  })

const dirs_of = (value) =>
  Array.isArray(value) ? Object.freeze(value.map(String).filter((entry) => entry !== '')) : null

const strings_of = (value, fallback) =>
  Array.isArray(value) && value.length > 0 ? Object.freeze(value.map(String).filter((entry) => entry !== '')) : fallback

const sources_of = (raw = {}, options = {}) => {
  const declared = raw?.sources ?? {}
  const overrides = options.sources ?? {}
  return Object.freeze(
    Object.fromEntries(SOURCES.map((name) => [name, overrides[name] ?? declared[name] !== false])),
  )
}

export const normalize_config = (raw = {}, options = {}) => {
  const source = raw ?? {}
  const terminal = strings_of(source.terminal, DEFAULT_TERMINAL)
  const desktop_env = strings_of(source.desktopEnv, null)
  return Object.freeze({
    sources: sources_of(source, options),
    terminal: terminal.length === 0 ? DEFAULT_TERMINAL : terminal,
    desktopEnv: desktop_env === null || desktop_env === undefined ? null : desktop_env,
    maxRows: clamp(Number(source.maxRows) || DEFAULT_MAX_ROWS, MIN_ROWS, MAX_ROWS),
    files: files_of(source.files),
    mediaDirs: dirs_of(source.mediaDirs),
    usagePath: typeof source.usagePath === 'string' && source.usagePath !== '' ? source.usagePath : usage_path(),
  })
}

export const sample_config = () =>
  `${JSON.stringify(
    {
      sources: { desktop: true, path: true, hosts: true, files: true, media: true, collections: true },
      terminal: ['xterm'],
      desktopEnv: null,
      maxRows: DEFAULT_MAX_ROWS,
      files: { depth: DEFAULT_DEPTH, limit: DEFAULT_LIMIT },
      mediaDirs: null,
    },
    null,
    2,
  )}\n`
