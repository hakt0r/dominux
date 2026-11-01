// font — a compact TrueType glyph source for the bar. Parsing and maths live in
// tables/glyph/raster; this file owns the font object, its cache and the API.

import { advance_of, read_cmap, read_directory, read_head, read_hhea, read_hmtx, read_loca, read_maxp } from './tables.js'
import { bounds_of, flatten_contours, read_glyph } from './glyph.js'
import { rasterize } from './raster.js'

const DEFAULT_SIZE = 13
const CACHE_LIMIT = 512
const WHITE = [255, 255, 255]
const EMPTY = new Uint8Array(0)

export const load_font = (bytes) => attempt(() => build_font(bytes))

const attempt = (run) => {
  try {
    return run()
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error))
  }
}

const build_font = (bytes) => {
  const directory = read_directory(bytes)
  if (directory instanceof Error) return directory
  const { view, tables } = directory
  const head = read_head(view, tables.get('head'))
  const maxp = read_maxp(view, tables.get('maxp'))
  const hhea = read_hhea(view, tables.get('hhea'))
  if (head.units_per_em <= 0 || maxp.num_glyphs <= 0) return new Error('font: malformed metrics')
  const hmtx = read_hmtx(view, tables.get('hmtx'), hhea.num_h_metrics)
  const loca = read_loca(view, head, maxp, tables.get('loca'))
  const cmap = read_cmap(view, tables.get('cmap'))
  const source = { view, loca, glyf_offset: tables.get('glyf').offset, num_glyphs: maxp.num_glyphs }
  return create_font({ source, head, hhea, hmtx, cmap })
}

const create_font = ({ source, head, hhea, hmtx, cmap }) => {
  const upem = head.units_per_em
  const cache = new Map()
  const scale_of = (size) => pixels_of(size) / upem
  const advance_scaled = (gid, size) => Math.round(advance_of(hmtx, gid) * scale_of(size))
  const fallback = (size) => advance_scaled(0, size) || Math.max(1, Math.round(pixels_of(size) / 2))
  const context = { source, cmap, cache, scale_of, advance_scaled }
  const glyph = (codepoint, size) => glyph_cached(context, codepoint, size)
  const metrics = (size) => metrics_of(hhea, upem, size)
  const measure = (text, size) => measure_text(text, size, metrics, glyph, fallback)
  const draw = (frame, options = {}) => draw_text({ glyph, metrics, fallback }, frame, options)
  return { metrics, measure, glyph, draw }
}

const pixels_of = (size) => {
  const pixels = Number(size)
  return Number.isFinite(pixels) && pixels > 0 ? pixels : DEFAULT_SIZE
}

const metrics_of = (hhea, upem, size) => {
  const scale = pixels_of(size) / upem
  return {
    ascent: Math.round(hhea.ascender * scale),
    descent: Math.round(-hhea.descender * scale),
    line_gap: Math.round(hhea.line_gap * scale),
    units_per_em: upem,
  }
}

const glyph_cached = (font, codepoint, size) => {
  const em = pixels_of(size)
  const key = `${codepoint}:${em}`
  const cached = font.cache.get(key)
  if (cached !== undefined) return cached
  const composed = attempt(() => compose_glyph(font, codepoint, em))
  const glyph = composed instanceof Error ? null : composed
  remember(font.cache, key, glyph)
  return glyph
}

const remember = (cache, key, glyph) => {
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value)
  cache.set(key, glyph)
}

const compose_glyph = (font, codepoint, size) => {
  const gid = font.cmap(codepoint)
  if (gid === 0) return null
  const advance = font.advance_scaled(gid, size)
  return build_glyph(font.source, gid, font.scale_of(size), advance)
}

const build_glyph = (source, gid, scale, advance) => {
  const contours = read_glyph(source, gid)
  if (contours.length === 0) return blank_glyph(advance)
  return raster_glyph(contours, scale, advance)
}

const blank_glyph = (advance) => ({ width: 0, height: 0, left: 0, top: 0, advance, coverage: EMPTY })

const raster_glyph = (contours, scale, advance) => {
  const bounds = bounds_of(contours)
  const left = Math.floor(bounds.min_x * scale)
  const right = Math.ceil(bounds.max_x * scale)
  const top = Math.ceil(bounds.max_y * scale)
  const bottom = Math.floor(bounds.min_y * scale)
  const width = Math.max(0, right - left)
  const height = Math.max(0, top - bottom)
  if (width === 0 || height === 0) return blank_glyph(advance)
  const paths = flatten_contours(contours, (point) => pixel_of(point, scale, left, top))
  return { width, height, left, top, advance, coverage: rasterize(paths, width, height) }
}

const pixel_of = (point, scale, left, top) => ({ x: point.x * scale - left, y: top - point.y * scale, on: point.on })

const measure_text = (text, size, metrics, glyph, fallback) => {
  const em = pixels_of(size)
  let width = 0
  for (const character of String(text ?? '')) {
    const ink = glyph(character.codePointAt(0), em)
    width += ink === null ? fallback(em) : ink.advance
  }
  const box = metrics(em)
  return { width, height: box.ascent + box.descent }
}

const draw_text = (font, frame, options) => {
  const text = String(options.text ?? '')
  const size = pixels_of(options.size)
  const color = options.color ?? WHITE
  const surface = surface_of(frame, options)
  const start = Math.round(Number(options.x) || 0)
  const line = Math.round(Number(options.y) || 0)
  const baseline = line + font.metrics(size).ascent
  const limit = options.max_width === undefined ? Infinity : start + Math.max(0, options.max_width)
  let cursor = start
  let drawn = 0
  for (const character of text) {
    const ink = font.glyph(character.codePointAt(0), size)
    const advance = ink === null ? font.fallback(size) : ink.advance
    if (cursor + advance > limit) break
    if (ink !== null) drawn += paint_glyph(surface, ink, cursor, baseline, limit, color)
    cursor += advance
  }
  return { width: cursor - start, drawn }
}

const paint_glyph = (surface, ink, pen, baseline, limit, color) => {
  if (ink.coverage.length === 0) return 0
  const origin_x = pen + ink.left
  const origin_y = baseline - ink.top
  let painted = 0
  for (let row = 0; row < ink.height; row++) {
    const y = origin_y + row
    if (y < 0 || y >= surface.height) continue
    for (let column = 0; column < ink.width; column++) {
      const coverage = ink.coverage[row * ink.width + column]
      if (coverage === 0) continue
      const x = origin_x + column
      if (x < 0 || x >= surface.width || x >= limit) continue
      blend_pixel(surface.data, (y * surface.width + x) * 4, color, coverage)
      painted += 1
    }
  }
  return painted > 0 ? 1 : 0
}

const blend_pixel = (frame, at, color, coverage) => {
  const alpha = coverage / 255
  const keep = 1 - alpha
  frame[at] = Math.round(color[2] * alpha + frame[at] * keep)
  frame[at + 1] = Math.round(color[1] * alpha + frame[at + 1] * keep)
  frame[at + 2] = Math.round(color[0] * alpha + frame[at + 2] * keep)
  frame[at + 3] = 255
}

const surface_of = (frame, options) => {
  const data = frame instanceof Uint8Array ? frame : frame?.data
  const bytes = data ?? EMPTY
  const pixels = Math.floor(bytes.length / 4)
  const declared_width = options.width ?? frame?.width
  const declared_height = options.height ?? frame?.height
  const width = declared_width ?? (declared_height ? pixels / declared_height : pixels)
  const height = declared_height ?? (declared_width ? pixels / declared_width : 1)
  return { data: bytes, width: Math.max(0, Math.floor(width)), height: Math.max(0, Math.floor(height)) }
}
