const SFNT = 0x00010000, TRUE = 0x74727565, OTTO = 0x4f54544f, TTCF = 0x74746366
const REQUIRED = ['head', 'maxp', 'hhea', 'hmtx', 'cmap', 'loca', 'glyf']
const DEFAULT_SIZE = 13, CACHE_LIMIT = 512, WHITE = [255, 255, 255], EMPTY = new Uint8Array(0)
const MAX_COMPONENT_DEPTH = 8, MAX_SUBDIVISION = 10, FLATNESS = 0.3
const ON_CURVE = 0x01, X_SHORT = 0x02, Y_SHORT = 0x04, REPEAT = 0x08, X_SAME = 0x10, Y_SAME = 0x20
const ARG_WORDS = 0x0001, ARGS_XY = 0x0002, HAVE_SCALE = 0x0008, MORE_COMPONENTS = 0x0020, HAVE_XY_SCALE = 0x0040, HAVE_2X2 = 0x0080
const SUB_SCANLINES = 4, MAX_COVERAGE = 255
const tag_of = (view, at) => String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3))
const pixels_of = (size) => { const pixels = Number(size); return Number.isFinite(pixels) && pixels > 0 ? pixels : DEFAULT_SIZE }
const attempt = (run) => { try { return run() } catch (error) { return error instanceof Error ? error : new Error(String(error)) } }
const read_directory = (bytes) => { if (!(bytes instanceof Uint8Array)) return new Error('font: expected a Uint8Array')
  if (bytes.length < 12) return new Error('font: truncated sfnt header')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), version = view.getUint32(0)
  if (version === OTTO) return new Error('font: CFF outlines are not supported')
  if (version === TTCF) return new Error('font: font collections are not supported')
  if (version !== SFNT && version !== TRUE) return new Error('font: unsupported sfnt version')
  const tables = new Map(), count = view.getUint16(4)
  for (let index = 0; index < count; index++) { const at = 12 + index * 16; tables.set(tag_of(view, at), { offset: view.getUint32(at + 8), length: view.getUint32(at + 12) }) }
  const missing = REQUIRED.find((tag) => !tables.has(tag))
  return missing === undefined ? { view, tables } : new Error(`font: missing ${missing} table`)
}
const read_head = (view, table) => ({ units_per_em: view.getUint16(table.offset + 18), loca_format: view.getInt16(table.offset + 50) })
const read_maxp = (view, table) => ({ num_glyphs: view.getUint16(table.offset + 4) })
const read_hhea = (view, table) => ({ ascender: view.getInt16(table.offset + 4), descender: view.getInt16(table.offset + 6), line_gap: view.getInt16(table.offset + 8), num_h_metrics: view.getUint16(table.offset + 34), })
const advance_of = (hmtx, gid) => hmtx.count <= 0 ? 0 : hmtx.view.getUint16(hmtx.offset + Math.min(gid, hmtx.count - 1) * 4)
const read_loca = (view, head, maxp, table) => { const long = head.loca_format === 1, step = long ? 4 : 2, offsets = new Uint32Array(maxp.num_glyphs + 1)
  for (let index = 0; index <= maxp.num_glyphs; index++) { const at = table.offset + index * step; offsets[index] = long ? view.getUint32(at) : view.getUint16(at) * 2 }
  return offsets }; const read_format_4 = (view, base, rank) => { const seg_count = view.getUint16(base + 6) >> 1, ends_at = base + 14
  const starts_at = ends_at + seg_count * 2 + 2, deltas_at = starts_at + seg_count * 2, ranges_at = deltas_at + seg_count * 2
  const ends = new Uint16Array(seg_count), segments = []; for (let index = 0; index < seg_count; index++) { ends[index] = view.getUint16(ends_at + index * 2)
    segments.push({ start: view.getUint16(starts_at + index * 2), delta: view.getInt16(deltas_at + index * 2), range: view.getUint16(ranges_at + index * 2), range_at: ranges_at + index * 2 }) }
  return { rank, lookup: (code) => { if (code < 0 || code > 0xffff) return 0; let low = 0, high = ends.length - 1
    while (low < high) { const middle = (low + high) >> 1; if (ends[middle] < code) low = middle + 1; else high = middle }
    const segment = segments[low]; if (segment === undefined || code < segment.start) return 0
    if (segment.range === 0) return (code + segment.delta) & 0xffff
    const at = segment.range_at + segment.range + (code - segment.start) * 2; if (at + 2 > view.byteLength) return 0
    const glyph = view.getUint16(at); return glyph === 0 ? 0 : (glyph + segment.delta) & 0xffff } } }
const read_format_12 = (view, base, rank) => { const count = view.getUint32(base + 12), groups = []
  for (let index = 0; index < count; index++) { const at = base + 16 + index * 12; groups.push({ start: view.getUint32(at), end: view.getUint32(at + 4), glyph: view.getUint32(at + 8) }) }
  return { rank, lookup: (code) => { let low = 0, high = groups.length - 1; while (low <= high) { const middle = (low + high) >> 1, group = groups[middle]
      if (code < group.start) high = middle - 1; else if (code > group.end) low = middle + 1
      else return group.glyph + (code - group.start) }; return 0 } } }; const read_cmap = (view, table) => { const subtables = [], seen = new Set(), count = view.getUint16(table.offset + 2)
  for (let index = 0; index < count; index++) { const at = table.offset + 4 + index * 8, platform = view.getUint16(at), offset = view.getUint32(at + 4)
    if (seen.has(offset)) continue; seen.add(offset); const base = table.offset + offset
    if (base + 2 > view.byteLength) continue
    const format = view.getUint16(base), unicode = platform === 0 || platform === 3
    if (format === 12) subtables.push(read_format_12(view, base, unicode ? 0 : 1))
    else if (format === 4) subtables.push(read_format_4(view, base, unicode ? 10 : 11)) }
  subtables.sort((left, right) => left.rank - right.rank)
  return (code) => { for (const subtable of subtables) { const glyph = subtable.lookup(code); if (glyph > 0) return glyph }; return 0 } }
const read_glyph = (source, gid, depth = 0) => { const { view, loca, glyf_offset, num_glyphs } = source
  if (!Number.isInteger(gid) || gid < 0 || gid >= num_glyphs || depth > MAX_COMPONENT_DEPTH) return []
  const start = loca[gid], end = loca[gid + 1]; if (end <= start) return []
  const base = glyf_offset + start, contours = view.getInt16(base)
  if (contours > 0) return read_simple(view, base, contours)
  return contours === 0 ? [] : read_composite(source, base, depth) }; const read_flags = (view, at, count) => { const flags = new Uint8Array(count)
  let cursor = at, point = 0; while (point < count) { const flag = view.getUint8(cursor++); flags[point++] = flag
    if ((flag & REPEAT) === 0) continue; const repeat = view.getUint8(cursor++)
    for (let extra = 0; extra < repeat && point < count; extra++) flags[point++] = flag }
  return { flags, next: cursor } }; const read_coords = (view, at, count, flags, short_bit, same_bit) => { const values = new Int32Array(count)
  let cursor = at, value = 0; for (let index = 0; index < count; index++) { const flag = flags[index]
    if ((flag & short_bit) !== 0) { const delta = view.getUint8(cursor++); value += (flag & same_bit) !== 0 ? delta : -delta } else if ((flag & same_bit) === 0) { value += view.getInt16(cursor); cursor += 2 }
    values[index] = value }; return { values, next: cursor } }; const read_simple = (view, base, contours) => { const ends = []
  for (let index = 0; index < contours; index++) ends.push(view.getUint16(base + 10 + index * 2))
  const count = ends[contours - 1] + 1, instructions = view.getUint16(base + 10 + contours * 2), start = base + 12 + contours * 2 + instructions
  const { flags, next } = read_flags(view, start, count), xs = read_coords(view, next, count, flags, X_SHORT, X_SAME), ys = read_coords(view, xs.next, count, flags, Y_SHORT, Y_SAME)
  const result = []; let first = 0; for (const end of ends) { const points = []
    for (let index = first; index <= end; index++) points.push({ x: xs.values[index], y: ys.values[index], on: (flags[index] & ON_CURVE) !== 0 })
    result.push(points); first = end + 1 }; return result }; const read_args = (view, at, flags) => { const words = (flags & ARG_WORDS) !== 0
  if ((flags & ARGS_XY) === 0) return { dx: 0, dy: 0, next: at + (words ? 4 : 2) }
  return words ? { dx: view.getInt16(at), dy: view.getInt16(at + 2), next: at + 4 } : { dx: view.getInt8(at), dy: view.getInt8(at + 1), next: at + 2 } }
const read_matrix = (view, at, flags) => { if ((flags & HAVE_SCALE) !== 0) { const scale = view.getInt16(at) / 16384; return { a: scale, b: 0, c: 0, d: scale, next: at + 2 } }
  if ((flags & HAVE_XY_SCALE) !== 0) return { a: view.getInt16(at) / 16384, b: 0, c: 0, d: view.getInt16(at + 2) / 16384, next: at + 4 }
  if ((flags & HAVE_2X2) !== 0) return { a: view.getInt16(at) / 16384, b: view.getInt16(at + 2) / 16384, c: view.getInt16(at + 4) / 16384, d: view.getInt16(at + 6) / 16384, next: at + 8 }
  return { a: 1, b: 0, c: 0, d: 1, next: at } }; const read_composite = (source, base, depth) => { const { view } = source, contours = []
  let at = base + 10, flags = 0; do { flags = view.getUint16(at); const gid = view.getUint16(at + 2); at += 4
    const args = read_args(view, at, flags); at = args.next; const matrix = read_matrix(view, at, flags)
    at = matrix.next; for (const contour of read_glyph(source, gid, depth + 1)) contours.push(contour.map((point) => ({ x: matrix.a * point.x + matrix.c * point.y + args.dx, y: matrix.b * point.x + matrix.d * point.y + args.dy, on: point.on, }))) } while ((flags & MORE_COMPONENTS) !== 0)
  return contours }; const bounds_of = (contours) => { const bounds = { min_x: Infinity, min_y: Infinity, max_x: -Infinity, max_y: -Infinity }
  for (const contour of contours) for (const point of contour) { if (point.x < bounds.min_x) bounds.min_x = point.x
    if (point.y < bounds.min_y) bounds.min_y = point.y; if (point.x > bounds.max_x) bounds.max_x = point.x
    if (point.y > bounds.max_y) bounds.max_y = point.y }; return bounds }
const midpoint = (left, right) => ({ x: (left.x + right.x) / 2, y: (left.y + right.y) / 2 })
const flat_enough = (from, control, to) => { const dx = to.x - from.x, dy = to.y - from.y, length2 = dx * dx + dy * dy
  if (length2 === 0) return Math.hypot(control.x - from.x, control.y - from.y) <= FLATNESS
  const cross = (control.x - from.x) * dy - (control.y - from.y) * dx
  return cross * cross <= FLATNESS * FLATNESS * length2 }; const subdivide = (path, from, control, to, depth) => { if (depth >= MAX_SUBDIVISION || flat_enough(from, control, to)) { path.push([to.x, to.y]); return }
  const left = midpoint(from, control), right = midpoint(control, to), middle = midpoint(left, right)
  subdivide(path, from, left, middle, depth + 1); subdivide(path, middle, right, to, depth + 1) }
const emit_quadratic = (path, from, control, to) => { if (control === null) { path.push([to.x, to.y]); return }; subdivide(path, from, control, to, 0) }
const flatten_contour = (points) => { const count = points.length, first = points[0], last = points[count - 1]
  const start = first.on ? first : last.on ? last : midpoint(last, first), from = first.on ? 1 : 0, path = [[start.x, start.y]]
  let current = start, control = null; for (let step = 0; step < count; step++) { const point = points[(from + step) % count]
    if (point.on) { emit_quadratic(path, current, control, point); control = null; current = point; continue }
    if (control !== null) { const implied = midpoint(control, point); emit_quadratic(path, current, control, implied); current = implied }
    control = point }; if (control !== null) emit_quadratic(path, current, control, start); return path }
const flatten_contours = (contours, to_pixel) => contours.map((contour) => flatten_contour(contour.map(to_pixel))).filter((path) => path.length >= 3)
let scratch = new Float64Array(0); const add_span = (accumulator, start, end, width) => { const left = Math.max(start, 0), right = Math.min(end, width)
  if (right <= left) return; for (let pixel = Math.floor(left); pixel <= Math.ceil(right) - 1; pixel++) { const overlap = Math.min(right, pixel + 1) - Math.max(left, pixel)
    if (overlap > 0) accumulator[pixel] += overlap } }; const rasterize = (paths, width, height) => { const coverage = new Uint8Array(width * height)
  if (width <= 0 || height <= 0 || paths.length === 0) return coverage; const edges = []
  for (const path of paths) for (let index = 0; index < path.length; index++) { const from = path[index], to = path[(index + 1) % path.length]
    if (from[1] !== to[1]) edges.push({ x0: from[0], y0: from[1], x1: to[0], y1: to[1] }) }
  if (scratch.length < width) scratch = new Float64Array(width); const accumulator = scratch.subarray(0, width)
  for (let row = 0; row < height; row++) { accumulator.fill(0); for (let sample = 0; sample < SUB_SCANLINES; sample++) { const y = row + (sample + 0.5) / SUB_SCANLINES, crossings = []
      for (const edge of edges) { const down = edge.y0 <= y && edge.y1 > y, up = edge.y1 <= y && edge.y0 > y
        if (!down && !up) continue; const t = (y - edge.y0) / (edge.y1 - edge.y0)
        crossings.push({ x: edge.x0 + t * (edge.x1 - edge.x0), direction: down ? 1 : -1 }) }
      if (crossings.length < 2) continue; crossings.sort((left, right) => left.x - right.x); let winding = 0, start = 0
      for (const crossing of crossings) { const before = winding; winding += crossing.direction
        if (before === 0 && winding !== 0) start = crossing.x
        else if (before !== 0 && winding === 0) add_span(accumulator, start, crossing.x, width) } }
    const base = row * width
    for (let column = 0; column < width; column++) coverage[base + column] = Math.min(MAX_COVERAGE, Math.round((accumulator[column] * MAX_COVERAGE) / SUB_SCANLINES)) }
  return coverage }
const blank_glyph = (advance) => ({ width: 0, height: 0, left: 0, top: 0, advance, coverage: EMPTY })
const raster_glyph = (contours, scale, advance) => { const bounds = bounds_of(contours), left = Math.floor(bounds.min_x * scale), right = Math.ceil(bounds.max_x * scale)
  const top = Math.ceil(bounds.max_y * scale), bottom = Math.floor(bounds.min_y * scale), width = Math.max(0, right - left), height = Math.max(0, top - bottom)
  if (width === 0 || height === 0) return blank_glyph(advance)
  const paths = flatten_contours(contours, (point) => ({ x: point.x * scale - left, y: top - point.y * scale, on: point.on }))
  return { width, height, left, top, advance, coverage: rasterize(paths, width, height) } }
const metrics_of = (hhea, upem, size) => { const scale = pixels_of(size) / upem
  return { ascent: Math.round(hhea.ascender * scale), descent: Math.round(-hhea.descender * scale), line_gap: Math.round(hhea.line_gap * scale), units_per_em: upem } }
const compose_glyph = (font, codepoint, size) => { const gid = font.cmap(codepoint); if (gid === 0) return null
  const advance = font.advance_scaled(gid, size), contours = read_glyph(font.source, gid)
  return contours.length === 0 ? blank_glyph(advance) : raster_glyph(contours, font.scale_of(size), advance) }
const glyph_cached = (font, codepoint, size) => {
  const em = pixels_of(size), key = `${codepoint}:${em}`
  if (font.cache.has(key)) return font.cache.get(key)
  const composed = attempt(() => compose_glyph(font, codepoint, em)), glyph = composed instanceof Error ? null : composed
  if (font.cache.size >= CACHE_LIMIT) font.cache.delete(font.cache.keys().next().value); font.cache.set(key, glyph)
  return glyph }; const measure_text = (text, size, metrics, glyph, fallback) => { const em = pixels_of(size)
  let width = 0
  for (const character of String(text ?? '')) { const ink = glyph(character.codePointAt(0), em); width += ink === null ? fallback(em) : ink.advance }
  const box = metrics(em); return { width, height: box.ascent + box.descent } }
const blend_pixel = (frame, at, color, coverage) => { const alpha = coverage / 255, keep = 1 - alpha
  frame[at] = Math.round(color[2] * alpha + frame[at] * keep)
  frame[at + 1] = Math.round(color[1] * alpha + frame[at + 1] * keep)
  frame[at + 2] = Math.round(color[0] * alpha + frame[at + 2] * keep); frame[at + 3] = 255 }
const surface_of = (frame, options) => { const bytes = (frame instanceof Uint8Array ? frame : frame?.data) ?? EMPTY, pixels = Math.floor(bytes.length / 4)
  const declared_width = options.width ?? frame?.width, declared_height = options.height ?? frame?.height
  const width = declared_width ?? (declared_height ? pixels / declared_height : pixels), height = declared_height ?? (declared_width ? pixels / declared_width : 1)
  return { data: bytes, width: Math.max(0, Math.floor(width)), height: Math.max(0, Math.floor(height)) } }
const paint_glyph = (surface, ink, pen, baseline, limit, color) => { if (ink.coverage.length === 0) return 0
  const origin_x = pen + ink.left, origin_y = baseline - ink.top; let painted = 0
  for (let row = 0; row < ink.height; row++) { const y = origin_y + row; if (y < 0 || y >= surface.height) continue
    for (let column = 0; column < ink.width; column++) { const coverage = ink.coverage[row * ink.width + column]
      if (coverage === 0) continue; const x = origin_x + column; if (x < 0 || x >= surface.width || x >= limit) continue
      blend_pixel(surface.data, (y * surface.width + x) * 4, color, coverage); painted += 1 } }
  return painted > 0 ? 1 : 0 }; const draw_text = (font, frame, options) => { const text = String(options.text ?? ''), size = pixels_of(options.size), color = options.color ?? WHITE
  const surface = surface_of(frame, options), start = Math.round(Number(options.x) || 0)
  const baseline = Math.round(Number(options.y) || 0) + font.metrics(size).ascent
  const limit = options.max_width === undefined ? Infinity : start + Math.max(0, options.max_width)
  let cursor = start, drawn = 0; for (const character of text) { const ink = font.glyph(character.codePointAt(0), size), advance = ink === null ? font.fallback(size) : ink.advance
    if (cursor + advance > limit) break
    if (ink !== null) drawn += paint_glyph(surface, ink, cursor, baseline, limit, color); cursor += advance }
  return { width: cursor - start, drawn } }; const create_font = ({ source, head, hhea, hmtx, cmap }) => { const upem = head.units_per_em, cache = new Map(), scale_of = (size) => pixels_of(size) / upem
  const advance_scaled = (gid, size) => Math.round(advance_of(hmtx, gid) * scale_of(size))
  const fallback = (size) => advance_scaled(0, size) || Math.max(1, Math.round(pixels_of(size) / 2))
  const glyph = (codepoint, size) => glyph_cached({ source, cmap, cache, scale_of, advance_scaled }, codepoint, size)
  const metrics = (size) => metrics_of(hhea, upem, size)
  const measure = (text, size) => measure_text(text, size, metrics, glyph, fallback)
  const draw = (frame, options = {}) => draw_text({ glyph, metrics, fallback }, frame, options)
  return { metrics, measure, glyph, draw } }; const build_font = (bytes) => { const directory = read_directory(bytes)
  if (directory instanceof Error) return directory; const { view, tables } = directory
  const head = read_head(view, tables.get('head')), maxp = read_maxp(view, tables.get('maxp')), hhea = read_hhea(view, tables.get('hhea'))
  if (head.units_per_em <= 0 || maxp.num_glyphs <= 0) return new Error('font: malformed metrics')
  const hmtx = { view, offset: tables.get('hmtx').offset, count: hhea.num_h_metrics }
  const loca = read_loca(view, head, maxp, tables.get('loca')), cmap = read_cmap(view, tables.get('cmap'))
  return create_font({ source: { view, loca, glyf_offset: tables.get('glyf').offset, num_glyphs: maxp.num_glyphs }, head, hhea, hmtx, cmap }) }
export const load_font = (bytes) => attempt(() => build_font(bytes))
