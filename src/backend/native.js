// native — one resolver for every dominux native feature library.

import { dlopen } from 'rt:ffi'
import { env as process_env, stat } from 'rt:io'

const DEV_DIRS = Object.freeze(['native', 'projects/dominux/native'])
const FEATURE_ENV = Object.freeze({
  shim: Object.freeze(['DOMINUX_SHIM']),
  wayland: Object.freeze(['DOMINUX_WL', 'DOMINUX_WL_LIB']),
  popup: Object.freeze(['DOMINUX_POPUP', 'DOMINUX_POPUP_LIB']),
})
const EXTRA_ENV = Object.freeze({
  DOMINUX_WL: Object.freeze(['DOMINUX_WL_LIB']),
  DOMINUX_POPUP: Object.freeze(['DOMINUX_POPUP_LIB']),
})
const LIB_DIR_ENV = 'DOMINUX_NATIVE_LIB_DIR'

const the_error = (error) => error
const noop = () => {}
const the_empty = () => []
const as_true = () => true
const as_false = () => false
const exists = (path) => Promise.resolve().then(() => stat(path)).then(as_true, as_false)

const env_names = (spec) => {
  if (spec === null || spec === undefined) return []
  if (Array.isArray(spec)) return spec.flatMap(env_names)
  const value = String(spec)
  if (value.startsWith('DOMINUX_')) return [value, ...(EXTRA_ENV[value] ?? [])]
  const mapped = FEATURE_ENV[value.toLowerCase()]
  return mapped ?? [`DOMINUX_${value.toUpperCase()}_LIB`, `DOMINUX_${value.toUpperCase()}`]
}

const read_env = (get_env, name) => {
  const value = get_env(name)
  return typeof value === 'string' && value !== '' ? value : null
}

let layout_loaded = null

const layout_module = async () => {
  if (layout_loaded === null) {
    const loaded = await import('../../tools/cli/layout.js').catch(the_error)
    layout_loaded = loaded instanceof Error ? false : loaded
  }
  return layout_loaded === false ? null : layout_loaded
}

const layout_aliases = async (name) => {
  const layout = await layout_module()
  if (layout === null || typeof layout.native_names !== 'function') return []
  return layout.native_names(name).slice(1)
}

const layout_dirs = async () => {
  const layout = await layout_module()
  if (layout === null || typeof layout.native_search_dirs !== 'function') return []
  const dirs = await layout.native_search_dirs().catch(the_empty)
  return Array.isArray(dirs) ? dirs : []
}

const unique = (values) => [...new Set(values.filter((value) => typeof value === 'string' && value !== ''))]

const names_for = async (name, aliases) => {
  const chosen = Array.isArray(aliases) ? aliases : await layout_aliases(name)
  return [name, ...chosen.filter((alias) => alias !== name)]
}

export const candidate_paths = async (name, options = {}) => {
  const get_env = options.get_env ?? process_env
  const names = await names_for(name, options.aliases)
  const dirs = options.dirs ?? [...await layout_dirs(), ...DEV_DIRS]
  const overrides = env_names(options.env).map((key) => read_env(get_env, key)).filter(Boolean)
  const lib_dir = read_env(get_env, LIB_DIR_ENV)
  const adjacent = [lib_dir, ...dirs].filter(Boolean).flatMap((dir) => names.map((entry) => `${dir}/${entry}`))
  return unique([...overrides, ...adjacent, name])
}

export const resolve_path = async (name, options = {}) => {
  const check = options.exists ?? exists
  const candidates = await candidate_paths(name, options)
  for (const candidate of candidates) {
    if (await check(candidate)) return candidate
  }
  return null
}

const bind_entry = async (lib, [key, spec]) => {
  const [symbol_name, signature] = spec
  const symbol = await lib.symbol(symbol_name, signature).catch(the_error)
  if (symbol instanceof Error) return new Error(`cannot resolve ${symbol_name}: ${symbol.message}`)
  return [key, (...args) => symbol.call(...args)]
}

const table_entries = (table) =>
  Array.isArray(table)
    ? table.map(([key, symbol_name, signature]) => [key, [symbol_name, signature]])
    : Object.entries(table)

const bind_symbols = async (lib, table) => {
  const entries = await Promise.all(table_entries(table).map((entry) => bind_entry(lib, entry)))
  const failure = entries.find((entry) => entry instanceof Error)
  return failure instanceof Error ? failure : Object.fromEntries(entries)
}

const open_candidate = async (candidate, options) => {
  const lib = await dlopen(candidate).catch(the_error)
  if (lib instanceof Error) return lib
  if (options.symbols === undefined) return { lib, path: candidate, symbols: {} }
  const symbols = await bind_symbols(lib, options.symbols)
  if (!(symbols instanceof Error)) return { lib, path: candidate, symbols }
  await lib.close().catch(noop)
  return symbols
}

export const open_native = async (name, options = {}) => {
  const candidates = await candidate_paths(name, options)
  let failure = null
  for (const candidate of candidates) {
    const opened = await open_candidate(candidate, options)
    if (!(opened instanceof Error)) return opened
    failure = opened
  }
  return failure instanceof Error ? failure : new Error(`dominux: cannot open ${name}`)
}
