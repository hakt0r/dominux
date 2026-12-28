import { create_lru } from './cache.js'
import { create_decoder } from './decode.js'
import { sniff } from './format.js'
import { parse_index_theme, sort_directories } from './index-theme.js'
import { scale_down, tint_icon } from './scale.js'

const EXTENSIONS = Object.freeze(['.svg', '.png', '.xpm'])
const DEFAULT_THEME = 'hicolor'
const DEFAULT_TARGET = 22
const DEFAULT_SCALE = 1
const DEFAULT_COLOR = '#ffffff'
const DEFAULT_HOME = '/'
const DEFAULT_DATA_DIRS = '/usr/local/share:/usr/share'
const DEFAULT_PIXMAPS = '/usr/share/pixmaps'
const BYTES_PER_PIXEL = 4
const encoder = new TextEncoder()
const decoder = new TextDecoder()

const the_null = () => null
const the_error = (error) => error
const text = (value) => String(value ?? '').trim()
const list = (value) =>
  (Array.isArray(value) ? value : String(value ?? '').split(':'))
    .map((entry) => text(entry))
    .filter((entry) => entry !== '')

const env_reader = (env) => {
  if (typeof env === 'function') return env
  if (env !== null && env !== undefined && typeof env === 'object') return (name) => env[name] ?? null
  return the_null
}

const reader = (options) => options.read ?? options.readFile ?? options.fs?.readFile ?? null
const statter = (options) => options.stat ?? options.fs?.stat ?? null

const call_read = (read, path) => Promise.resolve().then(() => read(path)).catch(the_null)

const bytes_of = (value) => {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  if (Array.isArray(value)) return Uint8Array.from(value)
  if (typeof value === 'string') return encoder.encode(value)
  return null
}

const read_bytes = async (read, path) => {
  if (typeof read !== 'function') return null
  return bytes_of(await call_read(read, path))
}

const file_info = async (stat, path) => {
  if (typeof stat !== 'function') return { mtime: 0 }
  const value = await Promise.resolve().then(() => stat(path)).catch(the_null)
  if (value === null || value === undefined || value === false || value instanceof Error) return null
  if (typeof value === 'number') return { mtime: value }
  if (typeof value !== 'object') return { mtime: 0 }
  if (typeof value.isFile === 'function' && !value.isFile()) return null
  if (value.is_file === false) return null
  if (value.isDirectory === true || value.is_dir === true) return null
  const mtime = Number(value.mtimeMs ?? value.mtime ?? value.mtime_ms ?? 0)
  return { mtime: Number.isFinite(mtime) ? mtime : 0 }
}

export const search_paths = ({ env, home, xdg_data_home, xdg_data_dirs, pixmaps } = {}) => {
  const read_env = env_reader(env)
  const home_dir = text(home ?? read_env('HOME')) || DEFAULT_HOME
  const data_home = text(xdg_data_home ?? read_env('XDG_DATA_HOME')) || `${home_dir}/.local/share`
  const data_dirs = list(xdg_data_dirs ?? read_env('XDG_DATA_DIRS') ?? DEFAULT_DATA_DIRS)
  return Object.freeze({
    home_icons: `${home_dir}/.icons`,
    data_home_icons: `${data_home}/icons`,
    data_dirs_icons: data_dirs.map((dir) => `${dir}/icons`),
    pixmaps: text(pixmaps) || DEFAULT_PIXMAPS,
  })
}

const roots_of = (paths, custom_roots) => {
  const all = [...custom_roots, paths.home_icons, paths.data_home_icons, ...paths.data_dirs_icons]
  return [...new Set(all)]
}

const parse_color = (color) => {
  if (Array.isArray(color) && color.length >= 3) {
    return color.slice(0, 3).map((value) => Math.max(0, Math.min(255, Math.round(Number(value) || 0))))
  }
  const raw = text(color)
  const short = /^#?([0-9a-f]{3})$/i.exec(raw)
  if (short !== null) return short[1].split('').map((digit) => parseInt(`${digit}${digit}`, 16))
  const long = /^#?([0-9a-f]{6})$/i.exec(raw)
  if (long !== null) return [0, 2, 4].map((at) => parseInt(long[1].slice(at, at + 2), 16))
  return [255, 255, 255]
}

const split_name = (name) => {
  const lower = name.toLowerCase()
  const ext = EXTENSIONS.find((candidate) => lower.endsWith(candidate)) ?? null
  return ext === null ? { stem: name, ext: null } : { stem: name.slice(0, -ext.length), ext }
}

const extensions_for = (ext) => (ext === null ? EXTENSIONS : [ext])

const symbolic_of = (stem) => stem.endsWith('-symbolic')

const valid_icon = (icon) =>
  icon !== null && icon !== undefined && typeof icon === 'object' &&
  Number.isInteger(icon.width) && Number.isInteger(icon.height) &&
  icon.width > 0 && icon.height > 0 &&
  icon.rgba instanceof Uint8Array && icon.rgba.length >= icon.width * icon.height * BYTES_PER_PIXEL

export const create_theme_resolver = (options = {}) => {
  const read = reader(options)
  const stat = statter(options)
  const now = options.now ?? Date.now
  const cache = options.cache ?? create_lru({ capacity: options.cache_capacity ?? 256, now })
  const index_cache = new Map()
  const inflight = new Map()
  const paths = search_paths(options)
  const icon_decoder = options.decode === undefined || options.decode === null
    ? create_decoder({ native: options.native ?? null, backend: options.backend ?? null })
    : null
  const custom_decode = typeof options.decode === 'function' ? options.decode : null
  const default_target = Number(options.target) > 0 ? Number(options.target) : DEFAULT_TARGET
  const default_scale = Number(options.scale) > 0 ? Number(options.scale) : DEFAULT_SCALE
  const default_theme = text(options.theme ?? options.icon_theme) || DEFAULT_THEME
  const default_color = options.color ?? options.tint ?? DEFAULT_COLOR

  const index_at = async (path) => {
    const info = await file_info(stat, path)
    if (info === null) return null
    const key = `${path}|${info.mtime}`
    if (index_cache.has(key)) return index_cache.get(key)
    const bytes = await read_bytes(read, path)
    if (bytes === null) return null
    const parsed = parse_index_theme(decoder.decode(bytes))
    index_cache.set(key, parsed)
    return parsed
  }

  const base_index = async (base) => index_at(`${base}/index.theme`)

  const theme_index = async (theme, roots, custom_roots) => {
    for (const root of roots) {
      const bases = [`${root}/${theme}`]
      if (custom_roots.includes(root)) bases.push(root)
      for (const base of bases) {
        const index = await base_index(base)
        if (index !== null) return index
      }
    }
    return null
  }

  const theme_chain = async (start, roots, custom_roots) => {
    const result = []
    const seen = new Set()
    const visit = async (name) => {
      const key = text(name)
      if (key === '') return
      if (seen.has(key)) return
      seen.add(key)
      const index = await theme_index(key, roots, custom_roots)
      if (index === null) return
      result.push(key)
      for (const inherited of index.inherits) await visit(inherited)
    }
    await visit(start)
    await visit(DEFAULT_THEME)
    return result
  }

  const decode_result = async (bytes, meta) => {
    if (custom_decode !== null) {
      const result = await Promise.resolve().then(() => custom_decode(bytes, meta)).catch(the_error)
      if (result instanceof Error || result === null || result === undefined) return null
      const format = result.format ?? sniff(bytes)
      const rgba = result.rgba instanceof Uint8Array ? result.rgba : Uint8Array.from(result.rgba ?? [])
      const icon = { width: result.width, height: result.height, rgba, format }
      return valid_icon(icon) ? icon : null
    }
    const result = await icon_decoder.decode_bytes(bytes, { target: meta.target })
    return result instanceof Error || !valid_icon(result) ? null : result
  }

  const decode_bytes = async (bytes, meta) => {
    const decoded = await decode_result(bytes, meta)
    if (decoded === null) return null
    const scaled = scale_down(decoded, meta.target)
    return { ...scaled, format: decoded.format ?? null }
  }

  const load_path = async (path, meta) => {
    const info = await file_info(stat, path)
    if (info === null) return null
    const key = `${path}|${meta.target}|${meta.scale}|${meta.theme}|${meta.theme_path}|${info.mtime}`
    const cached = cache.get(key)
    if (cached !== undefined) return cached
    const pending = inflight.get(key)
    if (pending !== undefined) return pending
    const work = (async () => {
      const bytes = await read_bytes(read, path)
      if (bytes === null) return null
      const icon = await decode_bytes(bytes, meta)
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

  const search_custom_direct = async (stem, ext, custom_roots, meta) => {
    for (const root of custom_roots) {
      for (const suffix of extensions_for(ext)) {
        const found = await load_path(`${root}/${stem}${suffix}`, meta)
        if (found !== null) return found
      }
    }
    return null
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

  const search_themes = async (stem, ext, roots, custom_roots, meta) => {
    const chain = await theme_chain(meta.theme, roots, custom_roots)
    for (const theme of chain) {
      for (const root of roots) {
        const bases = [`${root}/${theme}`]
        if (custom_roots.includes(root)) bases.push(root)
        for (const base of bases) {
          const found = await search_theme_base(base, stem, ext, meta)
          if (found !== null) return found
        }
      }
    }
    return null
  }

  const search_pixmaps = async (stem, ext, meta) => {
    for (const suffix of extensions_for(ext)) {
      const found = await load_path(`${paths.pixmaps}/${stem}${suffix}`, meta)
      if (found !== null) return found
    }
    return null
  }

  const search = async (stem, ext, custom_roots, meta) => {
    const direct = await search_custom_direct(stem, ext, custom_roots, meta)
    if (direct !== null) return direct
    const themed = await search_themes(stem, ext, roots_of(paths, custom_roots), custom_roots, meta)
    return themed === null ? search_pixmaps(stem, ext, meta) : themed
  }

  const finish = (icon, symbolic, color) => {
    if (icon === null) return null
    if (symbolic && color !== null && color !== undefined) {
      return {
        ...tint_icon(icon, parse_color(color)),
        format: icon.format ?? null,
        path: icon.path,
        symbolic: true,
      }
    }
    return { ...icon, symbolic }
  }

  const resolve_path = async (path, meta, color) => {
    const icon = await load_path(path, meta)
    if (icon === null) return null
    const { stem } = split_name(path.slice(path.lastIndexOf('/') + 1))
    return finish(icon, symbolic_of(stem), color)
  }

  const resolve_variant = async (stem, ext, custom_roots, meta, color) => {
    const exact = await search(stem, ext, custom_roots, meta)
    if (exact !== null) return finish(exact, symbolic_of(stem), color)
    if (!symbolic_of(stem)) {
      const symbolic = await search(`${stem}-symbolic`, ext, custom_roots, meta)
      return symbolic === null ? null : finish(symbolic, true, color)
    }
    const plain = stem.slice(0, -'-symbolic'.length)
    const fallback = await search(plain, ext, custom_roots, meta)
    return fallback === null ? null : finish(fallback, false, color)
  }

  const resolve = async (name, call_options = {}) => {
    const raw = text(name)
    if (raw === '') return null
    const target = Number(call_options.target) > 0 ? Number(call_options.target) : default_target
    const milli = call_options.milli
    const scale = Number(call_options.scale) > 0
      ? Number(call_options.scale)
      : Number(milli) > 0 ? Number(milli) / 1000 : default_scale
    const theme = text(call_options.theme ?? call_options.icon_theme) || default_theme
    const theme_path = call_options.themePath ?? call_options.icon_theme_path ?? ''
    const custom_roots = list(theme_path)
    const color = call_options.color !== undefined ? call_options.color : default_color
    const meta = { target, scale, theme, theme_path: custom_roots.join(':') }
    if (raw.startsWith('/')) return resolve_path(raw, { ...meta, theme: '', theme_path: '' }, color)
    const { stem, ext } = split_name(raw)
    return resolve_variant(stem, ext, custom_roots, meta, color)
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

export const resolve_icon = (name, options = {}) => create_theme_resolver(options).resolve(name, options)

export { directory_score, parse_index_theme, parse_ini, sort_directories } from './index-theme.js'

export const create_icon_theme = create_theme_resolver
export const resolve_theme_icon = resolve_icon
