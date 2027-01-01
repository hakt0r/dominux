import { as_error } from '../../async.js'
import {
  advance_of,
  read_cmap,
  read_directory,
  read_glyph,
  read_head,
  read_hhea,
  read_loca,
  read_maxp,
} from './sfnt.js'
import { blank_glyph, paint_glyph, raster_glyph, surface_of } from './raster.js'
const DEFAULT_SIZE = 13, CACHE_LIMIT = 512, WHITE = [255, 255, 255]
const pixels_of = (size) => {
  const pixels = Number(size)
  return Number.isFinite(pixels) && pixels > 0 ? pixels : DEFAULT_SIZE
}
const attempt_sync = (run) => {
  try {
    return run()
  } catch (error) {
    return as_error(error)
  }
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
const compose_glyph = (font, codepoint, size) => {
  const gid = font.cmap(codepoint)
  if (gid === 0) return null
  const advance = font.advance_scaled(gid, size), contours = read_glyph(font.source, gid)
  return contours.length === 0 ? blank_glyph(advance) : raster_glyph(contours, font.scale_of(size), advance)
}
const glyph_cached = (font, codepoint, size) => {
  const em = pixels_of(size), key = `${codepoint}:${em}`
  if (font.cache.has(key)) return font.cache.get(key)
  const composed = attempt_sync(() => compose_glyph(font, codepoint, em)),
    glyph = composed instanceof Error ? null : composed
  if (font.cache.size >= CACHE_LIMIT) font.cache.delete(font.cache.keys().next().value)
  font.cache.set(key, glyph)
  return glyph
}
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
  const text = String(options.text ?? ''), size = pixels_of(options.size), color = options.color ?? WHITE
  const surface = surface_of(frame, options), start = Math.round(Number(options.x) || 0)
  const baseline = Math.round(Number(options.y) || 0) + font.metrics(size).ascent
  const limit = options.max_width === undefined ? Infinity : start + Math.max(0, options.max_width)
  let cursor = start, drawn = 0
  for (const character of text) {
    const ink = font.glyph(character.codePointAt(0), size), advance = ink === null ? font.fallback(size) : ink.advance
    if (cursor + advance > limit) break
    if (ink !== null) drawn += paint_glyph(surface, ink, cursor, baseline, limit, color)
    cursor += advance
  }
  return { width: cursor - start, drawn }
}
const create_font = ({ source, head, hhea, hmtx, cmap }) => {
  const upem = head.units_per_em, cache = new Map(), scale_of = (size) => pixels_of(size) / upem
  const advance_scaled = (gid, size) => Math.round(advance_of(hmtx, gid) * scale_of(size))
  const fallback = (size) => advance_scaled(0, size) || Math.max(1, Math.round(pixels_of(size) / 2))
  const glyph = (codepoint, size) => glyph_cached({ source, cmap, cache, scale_of, advance_scaled }, codepoint, size)
  const metrics = (size) => metrics_of(hhea, upem, size)
  const measure = (text, size) => measure_text(text, size, metrics, glyph, fallback)
  const draw = (frame, options = {}) => draw_text({ glyph, metrics, fallback }, frame, options)
  return { metrics, measure, glyph, draw }
}
const build_font = (bytes) => {
  const directory = read_directory(bytes)
  if (directory instanceof Error) return directory
  const { view, tables } = directory
  const head = read_head(view, tables.get('head')),
    maxp = read_maxp(view, tables.get('maxp')),
    hhea = read_hhea(view, tables.get('hhea'))
  if (head.units_per_em <= 0 || maxp.num_glyphs <= 0) return new Error('font: malformed metrics')
  const hmtx = { view, offset: tables.get('hmtx').offset, count: hhea.num_h_metrics }
  const loca = read_loca(view, head, maxp, tables.get('loca')), cmap = read_cmap(view, tables.get('cmap'))
  return create_font({
    source: { view, loca, glyf_offset: tables.get('glyf').offset, num_glyphs: maxp.num_glyphs },
    head,
    hhea,
    hmtx,
    cmap,
  })
}
// The font's DataView outlives this call; an arena-backed read view would release
// its arena on GC, so copy out before the glyph table is read lazily.
const detach = (bytes) => (typeof bytes?.retain === 'function' ? bytes.retain() : bytes)
export const load_font = (bytes) => attempt_sync(() => build_font(detach(bytes)))
