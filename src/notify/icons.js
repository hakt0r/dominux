// icons — notification icon resolution: app_icon paths and theme names, the
// deprecated desktop-entry hint, and the image-data/image-path hints. Pure
// apart from an injected filesystem and icon decoder; errors are values.

import { create_decoder } from '../icon/decode.js'
import { sniff } from '../icon/format.js'
import { MAX_PIXELS, MAX_SOURCE_SIDE } from '../icon/scale.js'
import { create_theme_resolver } from '../icon/theme.js'
import { icon_data_uri, svg_data_uri } from '../icon/uri.js'

const BYTES_PER_PIXEL = 4
const DEFAULT_TARGET = 22
const DEFAULT_THEME = 'hicolor'
const DEFAULT_COLOR = '#ffffff'
const DEFAULT_DATA_DIRS = '/usr/local/share:/usr/share'
const IMAGE_DATA_NAMES = Object.freeze(['image-data', 'image_data', 'icon_data'])
const IMAGE_PATH_NAMES = Object.freeze(['image-path', 'image_path'])

const the_null = () => null
const text = (value) => String(value ?? '').trim()
const bytes_of = (value) => {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  if (Array.isArray(value)) return Uint8Array.from(value)
  if (typeof value === 'string') return new TextEncoder().encode(value)
  return null
}
const text_of_bytes = (value) => {
  if (typeof value === 'string') return value
  const bytes = bytes_of(value)
  return bytes === null ? '' : new TextDecoder().decode(bytes)
}

const hint_of = (hints, name) => {
  if (hints instanceof Map) return hints.get(name)
  if (hints === null || typeof hints !== 'object') return undefined
  return hints[name]
}

const unwrap_variant = (value) => {
  if (value instanceof Map && value.has('value')) return value.get('value')
  if (value !== null && typeof value === 'object' && !Array.isArray(value) && 'value' in value) return value.value
  return value
}

export const decode_image_data = (
  value,
  { max_side = MAX_SOURCE_SIDE, max_pixels = MAX_PIXELS } = {},
) => {
  const data = unwrap_variant(value)
  if (!Array.isArray(data) || data.length < 7) return null
  const [width, height, rowstride, has_alpha, bits, channels, raw] = data
  const w = Math.trunc(Number(width))
  const h = Math.trunc(Number(height))
  const stride = Math.trunc(Number(rowstride))
  const depth = Math.trunc(Number(bits))
  const count = Math.trunc(Number(channels))
  if (!(w > 0) || !(h > 0)) return null
  if (w > max_side || h > max_side || w * h > max_pixels) return null
  if (depth !== 8 || (count !== 3 && count !== 4)) return null
  if (!(stride >= w * count)) return null
  const pixels = bytes_of(raw)
  if (pixels === null) return null
  if (pixels.length < stride * (h - 1) + w * count) return null
  const alpha = count === 4 && has_alpha !== false && has_alpha !== 0
  const rgba = new Uint8Array(w * h * BYTES_PER_PIXEL)
  for (let y = 0; y < h; y += 1) {
    const row = y * stride
    for (let x = 0; x < w; x += 1) {
      const source = row + x * count
      const at = (y * w + x) * BYTES_PER_PIXEL
      rgba[at] = pixels[source]
      rgba[at + 1] = pixels[source + 1]
      rgba[at + 2] = pixels[source + 2]
      rgba[at + 3] = alpha ? pixels[source + 3] : 255
    }
  }
  return { width: w, height: h, rgba }
}

export const parse_desktop_icon = (input) => {
  let group = ''
  for (const raw of String(input ?? '').split(/\r?\n/)) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#')) continue
    const header = /^\[([^\]]+)\]$/.exec(line)
    if (header !== null) {
      group = header[1].trim()
      continue
    }
    if (group !== 'Desktop Entry') continue
    const match = /^Icon\s*=\s*(.*)$/.exec(line)
    if (match !== null) return text(match[1])
  }
  return ''
}

const icon_record = (icon, meta) => {
  const width = Math.trunc(Number(icon.width)) || 0
  const height = Math.trunc(Number(icon.height)) || 0
  const rgba = icon.rgba instanceof Uint8Array ? icon.rgba : Uint8Array.from(icon.rgba ?? [])
  const record = {
    width,
    height,
    rgba,
    data_uri: meta.data_uri,
    source: meta.source,
  }
  if (meta.path !== undefined && meta.path !== null && meta.path !== '') record.path = meta.path
  if (meta.format !== undefined && meta.format !== null && meta.format !== '') record.format = meta.format
  return Object.freeze(record)
}

const data_icon = (icon, source, path = null) => {
  if (icon === null || icon === undefined || !(icon.width > 0) || !(icon.height > 0)) return null
  const uri = icon_data_uri(icon, 'png')
  if (typeof uri !== 'string' || uri === '') return null
  return icon_record(icon, { data_uri: uri, source, path })
}

const image_data_hint_of = (raw, limits) => {
  const hints = raw?.hints
  for (const name of IMAGE_DATA_NAMES) {
    const value = unwrap_variant(hint_of(hints, name))
    if (value === undefined || value === null) continue
    const icon = decode_image_data(value, limits)
    const record = icon === null ? null : data_icon(icon, 'image-data', null)
    if (record !== null) return record
  }
  return null
}

export const has_icon_source = (raw = {}) => {
  if (text(raw.app_icon) !== '') return true
  const hints = raw.hints
  for (const name of [...IMAGE_DATA_NAMES, ...IMAGE_PATH_NAMES]) {
    const value = unwrap_variant(hint_of(hints, name))
    if (value !== undefined && value !== null && value !== '') return true
  }
  return text(unwrap_variant(hint_of(hints, 'desktop-entry'))) !== ''
}

export const create_notification_icons = ({
  resolver = null,
  icon_resolver = null,
  resolve_icon = null,
  read_file = null,
  readFile = null,
  stat = null,
  env = null,
  home = null,
  xdg_data_home = null,
  xdg_data_dirs = null,
  native = null,
  backend = null,
  decode = null,
  target = DEFAULT_TARGET,
  scale = 1,
  theme = DEFAULT_THEME,
  color = DEFAULT_COLOR,
  max_side = MAX_SOURCE_SIDE,
  max_pixels = MAX_PIXELS,
} = {}) => {
  const read = typeof read_file === 'function' ? read_file : typeof readFile === 'function' ? readFile : null
  const read_env = typeof env === 'function' ? env : env !== null && typeof env === 'object' ? (name) => env[name] : the_null
  const chosen = resolver ?? icon_resolver ?? resolve_icon
  const injected = chosen !== null && chosen !== undefined ? chosen : null
  let theme_resolver = injected !== null && typeof injected.resolve === 'function' ? injected : null
  const decoder = () => create_decoder({ native, backend, max_side, max_pixels })

  const theme_of = () => {
    if (theme_resolver !== null) return theme_resolver
    theme_resolver = create_theme_resolver({
      readFile: read,
      stat,
      env: read_env,
      home: home ?? undefined,
      xdg_data_home: xdg_data_home ?? undefined,
      xdg_data_dirs: xdg_data_dirs ?? undefined,
      native,
      backend,
      decode: decode ?? undefined,
      target,
      scale,
      theme,
      color,
    })
    return theme_resolver
  }

  const resolve_name = async (name, options) => {
    if (injected !== null && typeof injected === 'function') {
      return Promise.resolve().then(() => injected(name, options)).catch(the_null)
    }
    if (theme_resolver === null && read === null && stat === null) return null
    return Promise.resolve().then(() => theme_of().resolve(name, options)).catch(the_null)
  }

  const decode_bytes_icon = async (bytes) => {
    const format = sniff(bytes)
    if (format === 'svg') {
      const uri = svg_data_uri(new TextDecoder().decode(bytes))
      if (uri === null) return null
      return Object.freeze({ width: 0, height: 0, rgba: new Uint8Array(0), data_uri: uri, source: 'file', format: 'svg' })
    }
    const decoded = typeof decode === 'function'
      ? await Promise.resolve().then(() => decode(bytes, { format, target, max_side, max_pixels })).catch(the_null)
      : await decoder().decode_bytes(bytes, { format, target, max_side, max_pixels }).catch(the_null)
    if (decoded === null || decoded === undefined || decoded instanceof Error) return null
    if (typeof decoded.data_uri === 'string' && decoded.data_uri !== '') {
      return Object.freeze({
        width: Math.trunc(Number(decoded.width)) || 0,
        height: Math.trunc(Number(decoded.height)) || 0,
        rgba: decoded.rgba instanceof Uint8Array ? decoded.rgba : Uint8Array.from(decoded.rgba ?? []),
        data_uri: decoded.data_uri,
        source: 'file',
        format: decoded.format ?? format,
      })
    }
    const record = data_icon(decoded, 'file', null)
    return record === null ? null : Object.freeze({ ...record, format: decoded.format ?? format })
  }

  const load_file = async (path, source) => {
    if (read === null) return null
    const raw = await Promise.resolve().then(() => read(path)).catch(the_null)
    if (raw === null || raw === undefined) return null
    const bytes = bytes_of(raw)
    if (bytes === null) return null
    const icon = await decode_bytes_icon(bytes)
    if (icon === null) return null
    return Object.freeze({ ...icon, source, path })
  }

  const load_name = async (name, source) => {
    const found = await resolve_name(name, { target, scale, theme, color })
    if (found === null || found === undefined || found instanceof Error) return null
    if (typeof found.data_uri === 'string' && found.data_uri !== '') {
      return Object.freeze({
        width: Math.trunc(Number(found.width)) || 0,
        height: Math.trunc(Number(found.height)) || 0,
        rgba: found.rgba instanceof Uint8Array ? found.rgba : Uint8Array.from(found.rgba ?? []),
        data_uri: found.data_uri,
        source,
        path: found.path ?? null,
      })
    }
    const record = data_icon(found, source, found.path ?? null)
    return record === null ? null : Object.freeze({ ...record, format: found.format ?? null })
  }

  const load_source = async (value, source) => {
    const raw = text(value)
    if (raw === '') return null
    const path = raw.startsWith('file://') ? raw.slice('file://'.length) : raw
    if (path.startsWith('/')) return load_file(path, source)
    return load_name(path, source)
  }

  const load_desktop = async (entry) => {
    const name = text(entry)
    if (name === '' || read === null) return null
    if (name.startsWith('/')) {
      const text_value = text_of_bytes(await Promise.resolve().then(() => read(name)).catch(the_null))
      const icon = parse_desktop_icon(text_value)
      return icon === '' ? null : load_source(icon, 'desktop-entry')
    }
    const file = name.endsWith('.desktop') ? name : `${name}.desktop`
    const home_dir = text(home ?? read_env('HOME')) || '/'
    const data_home = text(xdg_data_home ?? read_env('XDG_DATA_HOME')) || `${home_dir}/.local/share`
    const dirs = text(xdg_data_dirs ?? read_env('XDG_DATA_DIRS') ?? DEFAULT_DATA_DIRS)
      .split(':')
      .map((dir) => text(dir))
      .filter((dir) => dir !== '')
    const bases = [`${data_home}/applications`, ...dirs.map((dir) => `${dir}/applications`)]
    for (const base of bases) {
      const raw = await Promise.resolve().then(() => read(`${base}/${file}`)).catch(the_null)
      if (raw === null || raw === undefined) continue
      const icon = parse_desktop_icon(text_of_bytes(raw))
      if (icon === '') continue
      const found = await load_source(icon, 'desktop-entry')
      if (found !== null) return found
    }
    return null
  }

  const limits = { max_side, max_pixels }

  const resolve_sync = (raw = {}) => image_data_hint_of(raw, limits)

  const resolve = async (raw = {}) => {
    const from_data = image_data_hint_of(raw, limits)
    if (from_data !== null) return from_data
    const hints = raw.hints
    for (const name of IMAGE_PATH_NAMES) {
      const value = unwrap_variant(hint_of(hints, name))
      if (value === undefined || value === null || text(value) === '') continue
      const icon = await load_source(value, 'image-path')
      if (icon !== null) return icon
    }
    const app_icon = text(raw.app_icon)
    if (app_icon !== '') {
      const icon = await load_source(app_icon, 'app-icon')
      if (icon !== null) return icon
    }
    const desktop = text(unwrap_variant(hint_of(hints, 'desktop-entry')))
    if (desktop !== '') {
      const icon = await load_desktop(desktop)
      if (icon !== null) return icon
    }
    return null
  }

  return Object.freeze({ resolve, resolve_sync })
}

export const resolve_notification_icon = (raw, options = {}) =>
  create_notification_icons(options).resolve(raw)
