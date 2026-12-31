import { the_error, the_null } from '../async.js'
import { bytes_or_null, release_bytes, valid_rgba_icon } from './bytes.js'
import { create_lru } from './cache.js'
import { create_decoder } from './decode.js'
import { sniff } from './format.js'
import { parse_index_theme, sort_directories } from './index-theme.js'
import { scale_down, tint_icon } from './scale.js'
const EXTENSIONS = Object.freeze(['.svg', '.png', '.xpm'])
const D_THEME = 'Adwaita'
const D_FALLBACK_THEME = 'hicolor'
const D_TARGET = 22
const D_SCALE = 1
const D_COLOR = '#ffffff'
const D_HOME = '/'
const D_DATA_DIRS = '/usr/local/share:/usr/share'
const D_PIXMAPS = '/usr/share/pixmaps'
const decoder = new TextDecoder()
const text = (v) => String(v ?? '').trim()
const list = (v) => (Array.isArray(v) ? v : String(v ?? '').split(':')).map(text).filter((e) => e !== '')
const env_reader = (env) =>
  typeof env === 'function'
    ? env
    : env !== null && env !== undefined && typeof env === 'object'
    ? (name) => env[name] ?? null
    : the_null
const reader = (o) => o.read ?? o.readFile ?? o.fs?.readFile ?? null
const statter = (o) => o.stat ?? o.fs?.stat ?? null
const call_read = (read, path) => Promise.resolve().then(() => read(path)).catch(the_null)
const read_bytes = async (read, path) => typeof read === 'function' ? bytes_or_null(await call_read(read, path)) : null
const file_info = async (stat, path) => {
  if (typeof stat !== 'function') return { mtime: 0 }
  const value = await Promise.resolve().then(() => stat(path)).catch(the_null)
  if (value === null || value === undefined || value === false || value instanceof Error) return null
  if (typeof value === 'number') return { mtime: value }
  if (typeof value !== 'object') return { mtime: 0 }
  if (
    (typeof value.isFile === 'function' && !value.isFile()) || value.is_file === false || value.isDirectory === true ||
    value.is_dir === true
  ) return null
  const mtime = Number(value.mtimeMs ?? value.mtime ?? value.mtime_ms ?? 0)
  return { mtime: Number.isFinite(mtime) ? mtime : 0 }
}
const search_paths = ({ env, home, xdg_data_home, xdg_data_dirs, pixmaps } = {}) => {
  const read_env = env_reader(env)
  const home_dir = text(home ?? read_env('HOME')) || D_HOME
  const data_home = text(xdg_data_home ?? read_env('XDG_DATA_HOME')) || `${home_dir}/.local/share`
  const data_dirs = list(xdg_data_dirs ?? read_env('XDG_DATA_DIRS') ?? D_DATA_DIRS)
  return Object.freeze({
    home_icons: `${home_dir}/.icons`,
    data_home_icons: `${data_home}/icons`,
    data_dirs_icons: data_dirs.map((dir) => `${dir}/icons`),
    pixmaps: text(pixmaps) || D_PIXMAPS,
  })
}
const roots_of = (
  paths,
  custom,
) => [...new Set([...custom, paths.home_icons, paths.data_home_icons, ...paths.data_dirs_icons])]
const parse_color = (color) => {
  if (Array.isArray(color) && color.length >= 3) {
    return color.slice(0, 3).map((v) => Math.max(0, Math.min(255, Math.round(Number(v) || 0))))
  }
  const raw = text(color)
  const short = /^#?([0-9a-f]{3})$/i.exec(raw)
  if (short !== null) return short[1].split('').map((d) => parseInt(`${d}${d}`, 16))
  const long = /^#?([0-9a-f]{6})$/i.exec(raw)
  return long === null ? [255, 255, 255] : [0, 2, 4].map((at) => parseInt(long[1].slice(at, at + 2), 16))
}
const split_name = (name) => {
  const ext = EXTENSIONS.find((c) => name.toLowerCase().endsWith(c)) ?? null
  return ext === null ? { stem: name, ext: null } : { stem: name.slice(0, -ext.length), ext }
}
const extensions_for = (ext) => ext === null ? EXTENSIONS : [ext]
const symbolic_of = (stem) => stem.endsWith('-symbolic')
export const create_theme_resolver = (options = {}) => {
  const read = reader(options)
  const stat = statter(options)
  const now = options.now ?? Date.now
  const cache = options.cache ?? create_lru({ capacity: options.cache_capacity ?? 256, now })
  const index_cache = new Map()
  const inflight = new Map()
  const read_env = env_reader(options.env)
  const paths = search_paths({ ...options, env: read_env })
  const icon_decoder = options.decode === undefined || options.decode === null
    ? create_decoder({ native: options.native ?? null, backend: options.backend ?? null })
    : null
  const custom_decode = typeof options.decode === 'function' ? options.decode : null
  const default_target = Number(options.target) > 0 ? Number(options.target) : D_TARGET
  const default_scale = Number(options.scale) > 0 ? Number(options.scale) : D_SCALE
  const default_theme = text(options.theme ?? options.icon_theme) || text(read_env('DOMINUX_ICON_THEME')) || D_THEME
  const default_color = options.color ?? options.tint ?? D_COLOR
  const index_at = async (path) => {
    const info = await file_info(stat, path)
    if (info === null) return null
    const key = `${path}|${info.mtime}`
    if (index_cache.has(key)) return index_cache.get(key)
    const bytes = await read_bytes(read, path)
    if (bytes === null) return null
    const parsed = parse_index_theme(decoder.decode(bytes))
    release_bytes(bytes)
    index_cache.set(key, parsed)
    return parsed
  }
  const base_index = (base) => index_at(`${base}/index.theme`)
  const bases_of = (root, theme, custom) => custom.includes(root) ? [`${root}/${theme}`, root] : [`${root}/${theme}`]
  const theme_index = async (theme, roots, custom) => {
    for (const root of roots) {
      for (const base of bases_of(root, theme, custom)) {
        const index = await base_index(base)
        if (index !== null) return index
      }
    }
    return null
  }
  const theme_chain = async (start, roots, custom) => {
    const result = []
    const seen = new Set()
    const visit = async (name) => {
      const key = text(name)
      if (key === '' || seen.has(key)) return
      seen.add(key)
      const index = await theme_index(key, roots, custom)
      if (index === null) return
      result.push(key)
      for (const inherited of index.inherits) await visit(inherited)
    }
    await visit(start)
    await visit(D_FALLBACK_THEME)
    return result
  }
  const decode_result = async (bytes, meta) => {
    if (custom_decode !== null) {
      const result = await Promise.resolve().then(() => custom_decode(bytes, meta)).catch(the_error)
      if (result instanceof Error || result === null || result === undefined) return null
      const icon = {
        width: result.width,
        height: result.height,
        rgba: result.rgba instanceof Uint8Array ? result.rgba : Uint8Array.from(result.rgba ?? []),
        format: result.format ?? sniff(bytes),
      }
      return valid_rgba_icon(icon) ? icon : null
    }
    const result = await icon_decoder.decode_bytes(bytes, { target: meta.target })
    return result instanceof Error || !valid_rgba_icon(result) ? null : result
  }
  const decode_bytes = async (bytes, meta) => {
    const decoded = await decode_result(bytes, meta)
    return decoded === null ? null : { ...scale_down(decoded, meta.target), format: decoded.format ?? null }
  }
  const load_path = async (path, meta) => {
    const info = await file_info(stat, path)
    if (info === null) return null
    const key = `${path}|${meta.target}|${meta.scale}|${meta.theme}|${meta.theme_path}|${info.mtime}`
    if (cache.get(key) !== undefined) return cache.get(key)
    if (inflight.has(key)) return inflight.get(key)
    const work = (async () => {
      const bytes = await read_bytes(read, path)
      if (bytes === null) return null
      const icon = await decode_bytes(bytes, meta)
      release_bytes(bytes)
      if (icon === null) return null
      const base = { ...icon, path, format: icon.format ?? null }
      cache.set(key, base)
      return base
    })()
    inflight.set(key, work)
    try {
      return await work
    } finally {
      inflight.delete(key)
    }
  }
  const search_theme_base = async (base, stem, ext, meta) => {
    const index = await base_index(base)
    if (index === null) return null
    for (const directory of sort_directories(index.directories, { target: meta.target, scale: meta.scale })) {
      for (const suffix of extensions_for(ext)) {
        const found = await load_path(`${base}/${directory.name}/${stem}${suffix}`, meta)
        if (found !== null) return found
      }
    }
    return null
  }
  const search = async (stem, ext, custom, meta) => {
    for (const root of custom) {
      for (const suffix of extensions_for(ext)) {
        const found = await load_path(`${root}/${stem}${suffix}`, meta)
        if (found !== null) return found
      }
    }
    const roots = roots_of(paths, custom)
    for (const theme of await theme_chain(meta.theme, roots, custom)) {
      for (const root of roots) {
        for (const base of bases_of(root, theme, custom)) {
          const found = await search_theme_base(base, stem, ext, meta)
          if (found !== null) return found
        }
      }
    }
    for (const suffix of extensions_for(ext)) {
      const found = await load_path(`${paths.pixmaps}/${stem}${suffix}`, meta)
      if (found !== null) return found
    }
    return null
  }
  const finish = (icon, symbolic, color) =>
    icon === null
      ? null
      : symbolic && color !== null && color !== undefined
      ? { ...tint_icon(icon, parse_color(color)), format: icon.format ?? null, path: icon.path, symbolic: true }
      : { ...icon, symbolic }
  const resolve_variant = async (stem, ext, custom, meta, color) => {
    const exact = await search(stem, ext, custom, meta)
    if (exact !== null) return finish(exact, symbolic_of(stem), color)
    if (!symbolic_of(stem)) {
      const symbolic = await search(`${stem}-symbolic`, ext, custom, meta)
      return symbolic === null ? null : finish(symbolic, true, color)
    }
    const fallback = await search(stem.slice(0, -'-symbolic'.length), ext, custom, meta)
    return fallback === null ? null : finish(fallback, false, color)
  }
  const resolve = async (name, call_options = {}) => {
    const raw = text(name)
    if (raw === '') return null
    const target = Number(call_options.target) > 0 ? Number(call_options.target) : default_target
    const milli = call_options.milli
    const scale = Number(call_options.scale) > 0
      ? Number(call_options.scale)
      : Number(milli) > 0
      ? Number(milli) / 1000
      : default_scale
    const theme = text(call_options.theme ?? call_options.icon_theme) || default_theme
    const custom = list(call_options.themePath ?? call_options.icon_theme_path ?? '')
    const color = call_options.color !== undefined ? call_options.color : default_color
    const meta = { target, scale, theme, theme_path: custom.join(':') }
    if (raw.startsWith('/')) {
      const icon = await load_path(raw, { ...meta, theme: '', theme_path: '' })
      return icon === null
        ? null
        : finish(icon, symbolic_of(split_name(raw.slice(raw.lastIndexOf('/') + 1)).stem), color)
    }
    const { stem, ext } = split_name(raw)
    return resolve_variant(stem, ext, custom, meta, color)
  }
  return Object.freeze({
    resolve,
    resolve_icon: resolve,
    clear() {
      cache.clear()
      index_cache.clear()
    },
    cache,
    paths,
  })
}
