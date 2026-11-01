// tables — sfnt table directory and the TrueType tables the rasterizer needs.
// Offsets are absolute into the font view; every reader assumes a valid table.

const SFNT = 0x00010000
const TRUE = 0x74727565
const OTTO = 0x4f54544f
const TTCF = 0x74746366
const REQUIRED = ['head', 'maxp', 'hhea', 'hmtx', 'cmap', 'loca', 'glyf']

const tag_of = (view, at) =>
  String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3))

export const read_directory = (bytes) => {
  if (!(bytes instanceof Uint8Array)) return new Error('font: expected a Uint8Array')
  if (bytes.length < 12) return new Error('font: truncated sfnt header')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const version = view.getUint32(0)
  if (version === OTTO) return new Error('font: CFF outlines are not supported')
  if (version === TTCF) return new Error('font: font collections are not supported')
  if (version !== SFNT && version !== TRUE) return new Error('font: unsupported sfnt version')
  const tables = read_records(view)
  const missing = REQUIRED.find((tag) => !tables.has(tag))
  if (missing !== undefined) return new Error(`font: missing ${missing} table`)
  return { view, tables }
}

const read_records = (view) => {
  const count = view.getUint16(4)
  const tables = new Map()
  for (let index = 0; index < count; index++) {
    const at = 12 + index * 16
    tables.set(tag_of(view, at), { offset: view.getUint32(at + 8), length: view.getUint32(at + 12) })
  }
  return tables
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

export const read_hmtx = (view, table, count) => ({ view, offset: table.offset, count })

export const advance_of = (hmtx, gid) => {
  if (hmtx.count <= 0) return 0
  const index = Math.min(gid, hmtx.count - 1)
  return hmtx.view.getUint16(hmtx.offset + index * 4)
}

export const read_loca = (view, head, maxp, table) => {
  const long = head.loca_format === 1
  const step = long ? 4 : 2
  const offsets = new Uint32Array(maxp.num_glyphs + 1)
  for (let index = 0; index <= maxp.num_glyphs; index++) {
    const at = table.offset + index * step
    offsets[index] = long ? view.getUint32(at) : view.getUint16(at) * 2
  }
  return offsets
}

export const read_cmap = (view, table) => {
  const subtables = []
  const seen = new Set()
  const count = view.getUint16(table.offset + 2)
  for (let index = 0; index < count; index++) {
    const at = table.offset + 4 + index * 8
    const platform = view.getUint16(at)
    const offset = view.getUint32(at + 4)
    if (seen.has(offset)) continue
    seen.add(offset)
    const subtable = read_subtable(view, table.offset + offset, platform)
    if (subtable !== null) subtables.push(subtable)
  }
  subtables.sort((left, right) => left.rank - right.rank)
  return (code) => lookup_subtables(subtables, code)
}

const read_subtable = (view, base, platform) => {
  if (base + 2 > view.byteLength) return null
  const format = view.getUint16(base)
  if (format === 12) return read_format_12(view, base, platform === 0 || platform === 3 ? 0 : 1)
  if (format === 4) return read_format_4(view, base, 10 + (platform === 0 || platform === 3 ? 0 : 1))
  return null
}

const read_format_4 = (view, base, rank) => {
  const seg_count = view.getUint16(base + 6) >> 1
  const ends_at = base + 14
  const starts_at = ends_at + seg_count * 2 + 2
  const deltas_at = starts_at + seg_count * 2
  const ranges_at = deltas_at + seg_count * 2
  const ends = new Uint16Array(seg_count)
  const segments = []
  for (let index = 0; index < seg_count; index++) {
    ends[index] = view.getUint16(ends_at + index * 2)
    segments.push({
      start: view.getUint16(starts_at + index * 2),
      delta: view.getInt16(deltas_at + index * 2),
      range: view.getUint16(ranges_at + index * 2),
      range_at: ranges_at + index * 2,
    })
  }
  return { rank, lookup: (code) => lookup_format_4(view, ends, segments, code) }
}

const lookup_format_4 = (view, ends, segments, code) => {
  if (code < 0 || code > 0xffff) return 0
  let low = 0
  let high = ends.length - 1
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

const read_format_12 = (view, base, rank) => {
  const count = view.getUint32(base + 12)
  const groups = []
  for (let index = 0; index < count; index++) {
    const at = base + 16 + index * 12
    groups.push({
      start: view.getUint32(at),
      end: view.getUint32(at + 4),
      glyph: view.getUint32(at + 8),
    })
  }
  return { rank, lookup: (code) => lookup_format_12(groups, code) }
}

const lookup_format_12 = (groups, code) => {
  let low = 0
  let high = groups.length - 1
  while (low <= high) {
    const middle = (low + high) >> 1
    const group = groups[middle]
    if (code < group.start) high = middle - 1
    else if (code > group.end) low = middle + 1
    else return group.glyph + (code - group.start)
  }
  return 0
}

const lookup_subtables = (subtables, code) => {
  for (const subtable of subtables) {
    const glyph = subtable.lookup(code)
    if (glyph > 0) return glyph
  }
  return 0
}
