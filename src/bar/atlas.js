export const ATLAS_CELL = 64, ATLAS_COLUMNS = 32
const ATLAS_ROWS = 32, ATLAS_CELLS = ATLAS_COLUMNS * ATLAS_ROWS
const ATLAS_WIDTH = ATLAS_COLUMNS * ATLAS_CELL, ATLAS_HEIGHT = ATLAS_ROWS * ATLAS_CELL
const ASCENT = 26, LINE_HEIGHT = ASCENT + 6
const FITS = (ink) => ink.width <= ATLAS_CELL && ink.height <= ATLAS_CELL
export const atlas_dimensions = Object.freeze({
  cell: ATLAS_CELL,
  columns: ATLAS_COLUMNS,
  width: ATLAS_WIDTH,
  height: ATLAS_HEIGHT,
  bytes: ATLAS_WIDTH * ATLAS_HEIGHT,
})
const place = (coverage, ink, origin_x, origin_y, width) => {
  if (!FITS(ink) || ink.coverage.length === 0) return
  for (let row = 0; row < ink.height; row++) {
    const from = row * ink.width
    coverage.set(ink.coverage.subarray(from, from + ink.width), (origin_y + row) * width + origin_x)
  }
}
export const create_atlas = (source) => {
  const coverage = new Uint8Array(atlas_dimensions.bytes), words = new Uint32Array(coverage.buffer)
  const cells = new Map(), fallback_advance = source.fallback_advance ?? 0
  let reserved = 0, version = 0
  const remember = (character) => {
    const ink = source.ink(character), slot = reserved % ATLAS_CELLS
    reserved += 1
    if (ink !== null && ink !== undefined && FITS(ink)) {
      const origin_x = (slot % ATLAS_COLUMNS) * ATLAS_CELL
      const origin_y = Math.floor(slot / ATLAS_COLUMNS) * ATLAS_CELL
      place(coverage, ink, origin_x, origin_y, ATLAS_WIDTH)
      version += 1
    }
    const record = ink === null || ink === undefined
      ? { cell: slot, left: 0, top: 0, width: 0, height: 0, advance: fallback_advance }
      : {
        cell: slot,
        left: ink.left,
        top: ink.top,
        width: FITS(ink) ? ink.width : 0,
        height: FITS(ink) ? ink.height : 0,
        advance: ink.advance,
      }
    cells.set(character, record)
    return record
  }
  return {
    cell: ATLAS_CELL,
    columns: ATLAS_COLUMNS,
    width: ATLAS_WIDTH,
    coverage,
    words,
    ascent: source.ascent ?? ASCENT,
    line_height: source.line_height ?? LINE_HEIGHT,
    width_of: (text) => source.width(text),
    glyph: (character) => cells.get(character) ?? remember(character),
    get version() {
      return version
    },
  }
}
