const SFNT = 0x00010000, TRUE = 0x74727565, OTTO = 0x4f54544f, TTCF = 0x74746366
const REQUIRED = ['head', 'maxp', 'hhea', 'hmtx', 'cmap', 'loca', 'glyf']
const MAX_COMPONENT_DEPTH = 8
const ON_CURVE = 0x01, X_SHORT = 0x02, Y_SHORT = 0x04, REPEAT = 0x08, X_SAME = 0x10, Y_SAME = 0x20
const ARG_WORDS = 0x0001,
  ARGS_XY = 0x0002,
  HAVE_SCALE = 0x0008,
  MORE_COMPONENTS = 0x0020,
  HAVE_XY_SCALE = 0x0040,
  HAVE_2X2 = 0x0080
const tag_of = (view, at) =>
  String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3))
export const read_directory = (bytes) => {
  if (!(bytes instanceof Uint8Array)) return new Error('font: expected a Uint8Array')
  if (bytes.length < 12) return new Error('font: truncated sfnt header')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), version = view.getUint32(0)
  if (version === OTTO) return new Error('font: CFF outlines are not supported')
  if (version === TTCF) return new Error('font: font collections are not supported')
  if (version !== SFNT && version !== TRUE) return new Error('font: unsupported sfnt version')
  const tables = new Map(), count = view.getUint16(4)
  for (let index = 0; index < count; index++) {
    const at = 12 + index * 16
    tables.set(tag_of(view, at), { offset: view.getUint32(at + 8), length: view.getUint32(at + 12) })
  }
  const missing = REQUIRED.find((tag) => !tables.has(tag))
  return missing === undefined ? { view, tables } : new Error(`font: missing ${missing} table`)
}
export const read_head = (view, table) => ({
  units_per_em: view.getUint16(table.offset + 18),
  loca_format: view.getInt16(table.offset + 50),
})
export const read_maxp = (view, table) => ({ num_glyphs: view.getUint16(table.offset + 4) })
export const read_hhea = (view, table) => ({
  ascender: view.getInt16(table.offset + 4),
  descender: view.getInt16(table.offset + 6),
  line_gap: view.getInt16(table.offset + 8),
  num_h_metrics: view.getUint16(table.offset + 34),
})
export const advance_of = (hmtx, gid) =>
  hmtx.count <= 0 ? 0 : hmtx.view.getUint16(hmtx.offset + Math.min(gid, hmtx.count - 1) * 4)
export const read_loca = (view, head, maxp, table) => {
  const long = head.loca_format === 1, step = long ? 4 : 2, offsets = new Uint32Array(maxp.num_glyphs + 1)
  for (let index = 0; index <= maxp.num_glyphs; index++) {
    const at = table.offset + index * step
    offsets[index] = long ? view.getUint32(at) : view.getUint16(at) * 2
  }
  return offsets
}
const read_format_4 = (view, base, rank) => {
  const seg_count = view.getUint16(base + 6) >> 1, ends_at = base + 14
  const starts_at = ends_at + seg_count * 2 + 2,
    deltas_at = starts_at + seg_count * 2,
    ranges_at = deltas_at + seg_count * 2
  const ends = new Uint16Array(seg_count), segments = []
  for (let index = 0; index < seg_count; index++) {
    ends[index] = view.getUint16(ends_at + index * 2)
    segments.push({
      start: view.getUint16(starts_at + index * 2),
      delta: view.getInt16(deltas_at + index * 2),
      range: view.getUint16(ranges_at + index * 2),
      range_at: ranges_at + index * 2,
    })
  }
  const lookup = (code) => {
    if (code < 0 || code > 0xffff) return 0
    let low = 0, high = ends.length - 1
    while (low < high) {
      const middle = (low + high) >> 1
      if (ends[middle] < code) low = middle + 1
      else high = middle
    }
    const segment = segments[low]
    if (segment === undefined || code < segment.start) return 0
    if (segment.range === 0) return (code + segment.delta) & 0xffff
    const at = segment.range_at + segment.range + (code - segment.start) * 2
    if (at + 2 > view.byteLength) return 0
    const glyph = view.getUint16(at)
    return glyph === 0 ? 0 : (glyph + segment.delta) & 0xffff
  }
  return { rank, lookup }
}
const read_format_12 = (view, base, rank) => {
  const count = view.getUint32(base + 12), groups = []
  for (let index = 0; index < count; index++) {
    const at = base + 16 + index * 12
    groups.push({ start: view.getUint32(at), end: view.getUint32(at + 4), glyph: view.getUint32(at + 8) })
  }
  const lookup = (code) => {
    let low = 0, high = groups.length - 1
    while (low <= high) {
      const middle = (low + high) >> 1, group = groups[middle]
      if (code < group.start) high = middle - 1
      else if (code > group.end) low = middle + 1
      else return group.glyph + (code - group.start)
    }
    return 0
  }
  return { rank, lookup }
}
export const read_cmap = (view, table) => {
  const subtables = [], seen = new Set(), count = view.getUint16(table.offset + 2)
  for (let index = 0; index < count; index++) {
    const at = table.offset + 4 + index * 8, platform = view.getUint16(at), offset = view.getUint32(at + 4)
    if (seen.has(offset)) continue
    seen.add(offset)
    const base = table.offset + offset
    if (base + 2 > view.byteLength) continue
    const format = view.getUint16(base), unicode = platform === 0 || platform === 3
    if (format === 12) subtables.push(read_format_12(view, base, unicode ? 0 : 1))
    else if (format === 4) subtables.push(read_format_4(view, base, unicode ? 10 : 11))
  }
  subtables.sort((left, right) => left.rank - right.rank)
  return (code) => {
    for (const subtable of subtables) {
      const glyph = subtable.lookup(code)
      if (glyph > 0) return glyph
    }
    return 0
  }
}
const read_flags = (view, at, count) => {
  const flags = new Uint8Array(count)
  let cursor = at, point = 0
  while (point < count) {
    const flag = view.getUint8(cursor++)
    flags[point++] = flag
    if ((flag & REPEAT) === 0) continue
    const repeat = view.getUint8(cursor++)
    for (let extra = 0; extra < repeat && point < count; extra++) flags[point++] = flag
  }
  return { flags, next: cursor }
}
const read_coords = (view, at, count, flags, short_bit, same_bit) => {
  const values = new Int32Array(count)
  let cursor = at, value = 0
  for (let index = 0; index < count; index++) {
    const flag = flags[index]
    if ((flag & short_bit) !== 0) {
      const delta = view.getUint8(cursor++)
      value += (flag & same_bit) !== 0 ? delta : -delta
    } else if ((flag & same_bit) === 0) {
      value += view.getInt16(cursor)
      cursor += 2
    }
    values[index] = value
  }
  return { values, next: cursor }
}
const read_simple = (view, base, contours) => {
  const ends = []
  for (let index = 0; index < contours; index++) ends.push(view.getUint16(base + 10 + index * 2))
  const count = ends[contours - 1] + 1,
    instructions = view.getUint16(base + 10 + contours * 2),
    start = base + 12 + contours * 2 + instructions
  const { flags, next } = read_flags(view, start, count),
    xs = read_coords(view, next, count, flags, X_SHORT, X_SAME),
    ys = read_coords(view, xs.next, count, flags, Y_SHORT, Y_SAME)
  const result = []
  let first = 0
  for (const end of ends) {
    const points = []
    for (let index = first; index <= end; index++) {
      points.push({ x: xs.values[index], y: ys.values[index], on: (flags[index] & ON_CURVE) !== 0 })
    }
    result.push(points)
    first = end + 1
  }
  return result
}
const read_args = (view, at, flags) => {
  const words = (flags & ARG_WORDS) !== 0
  if ((flags & ARGS_XY) === 0) return { dx: 0, dy: 0, next: at + (words ? 4 : 2) }
  return words
    ? { dx: view.getInt16(at), dy: view.getInt16(at + 2), next: at + 4 }
    : { dx: view.getInt8(at), dy: view.getInt8(at + 1), next: at + 2 }
}
const read_matrix = (view, at, flags) => {
  if ((flags & HAVE_SCALE) !== 0) {
    const scale = view.getInt16(at) / 16384
    return { a: scale, b: 0, c: 0, d: scale, next: at + 2 }
  }
  if ((flags & HAVE_XY_SCALE) !== 0) {
    return { a: view.getInt16(at) / 16384, b: 0, c: 0, d: view.getInt16(at + 2) / 16384, next: at + 4 }
  }
  if ((flags & HAVE_2X2) !== 0) {
    return {
      a: view.getInt16(at) / 16384,
      b: view.getInt16(at + 2) / 16384,
      c: view.getInt16(at + 4) / 16384,
      d: view.getInt16(at + 6) / 16384,
      next: at + 8,
    }
  }
  return { a: 1, b: 0, c: 0, d: 1, next: at }
}
const read_composite = (source, base, depth) => {
  const { view } = source, contours = []
  let at = base + 10, flags = 0
  do {
    flags = view.getUint16(at)
    const gid = view.getUint16(at + 2)
    at += 4
    const args = read_args(view, at, flags)
    at = args.next
    const matrix = read_matrix(view, at, flags)
    at = matrix.next
    for (const contour of read_glyph(source, gid, depth + 1)) {
      contours.push(
        contour.map((point) => ({
          x: matrix.a * point.x + matrix.c * point.y + args.dx,
          y: matrix.b * point.x + matrix.d * point.y + args.dy,
          on: point.on,
        })),
      )
    }
  } while ((flags & MORE_COMPONENTS) !== 0)
  return contours
}
export const read_glyph = (source, gid, depth = 0) => {
  const { view, loca, glyf_offset, num_glyphs } = source
  if (!Number.isInteger(gid) || gid < 0 || gid >= num_glyphs || depth > MAX_COMPONENT_DEPTH) return []
  const start = loca[gid], end = loca[gid + 1]
  if (end <= start) return []
  const base = glyf_offset + start, contours = view.getInt16(base)
  if (contours > 0) return read_simple(view, base, contours)
  return contours === 0 ? [] : read_composite(source, base, depth)
}
