export const ATLAS_CELL = 32, ATLAS_COLUMNS = 16
const CELL_BYTES = 32 * 32, ASCENT = 26, INITIAL = 32
const EMPTY = Object.freeze({ width: 0, height: 0, left: 0, top: 0, advance: 0, cell: 0 })
const next_pow2 = (value) => {
  let size = INITIAL
  while (size < value) size *= 2
  return size
}
const placements = (atlas) => {
  const size = atlas.size, cell = atlas.count, columns = ATLAS_COLUMNS, rows = Math.max(1, Math.ceil(size / columns))
  atlas.size = Math.max(size, next_pow2((cell + 1) * CELL_BYTES))
  return { cell, columns, rows }
}
const glyph_of = (atlas, entry) => {
  const { cell } = placements(atlas)
  atlas.words.set(entry.coverage, cell * CELL_BYTES)
  atlas.count += 1
  return Object.freeze({
    width: entry.width,
    height: entry.height,
    left: entry.left,
    top: entry.top,
    advance: entry.advance,
    cell,
  })
}
export const atlas_dimensions = Object.freeze({
  width: 32 * 32,
  columns: ATLAS_COLUMNS,
  cell: ATLAS_CELL,
  bytes: 256 * 1024,
})
export const create_atlas = (text) => {
  const words = new Uint8Array(atlas_dimensions.bytes),
    glyphs = new Map(),
    atlas = { words, size: atlas_dimensions.bytes, count: 0, version: 0 }
  const width_of = (value) => text.width(value)
  return {
    ascent: text.ascent ?? ASCENT,
    line_height: text.line_height ?? (ASCENT + 6),
    width_of,
    glyph(character) {
      if (glyphs.has(character)) return glyphs.get(character)
      const ink = text.ink(character)
      if (
        ink === undefined || ink === null || ink.width <= 0 || ink.height <= 0 || ink.width > ATLAS_CELL ||
        ink.height > ATLAS_CELL
      ) {
        glyphs.set(character, EMPTY)
        return EMPTY
      }
      const glyph = glyph_of(atlas, ink)
      glyphs.set(character, glyph)
      return glyph
    },
    get words() {
      return atlas.words
    },
    get size() {
      return atlas.size
    },
    get version() {
      return atlas.version
    },
    get count() {
      return atlas.count
    },
  }
}
