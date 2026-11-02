// atlas — the coverage bitmaps the shader samples. Glyph shapes are rasterised
// once, on the CPU, and packed into one storage buffer; every pixel the bar
// shows after that is the GPU's. A cell is one glyph, COLUMNS cells to a row.

export const ATLAS_CELL = 64
export const ATLAS_COLUMNS = 32
const ATLAS_ROWS = 32
const ATLAS_CELLS = ATLAS_COLUMNS * ATLAS_ROWS
const ATLAS_WIDTH = ATLAS_COLUMNS * ATLAS_CELL
const ATLAS_HEIGHT = ATLAS_ROWS * ATLAS_CELL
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
  const coverage = new Uint8Array(ATLAS_WIDTH * ATLAS_HEIGHT)
  const words = new Uint32Array(coverage.buffer)
  const cells = new Map()
  let reserved = 0
  let version = 0

  const remember = (character) => {
    const ink = source.ink(character)
    const slot = reserved % ATLAS_CELLS
    reserved += 1
    if (ink !== null && ink !== undefined && FITS(ink)) {
      place(coverage, ink, (slot % ATLAS_COLUMNS) * ATLAS_CELL, Math.floor(slot / ATLAS_COLUMNS) * ATLAS_CELL, ATLAS_WIDTH)
      version += 1
    }
    const record = ink === null || ink === undefined
      ? { cell: slot, left: 0, top: 0, width: 0, height: 0, advance: source.fallback_advance }
      : { cell: slot, left: ink.left, top: ink.top, width: FITS(ink) ? ink.width : 0, height: FITS(ink) ? ink.height : 0, advance: ink.advance }
    cells.set(character, record)
    return record
  }

  const glyph = (character) => cells.get(character) ?? remember(character)

  return {
    cell: ATLAS_CELL,
    columns: ATLAS_COLUMNS,
    width: ATLAS_WIDTH,
    coverage,
    words,
    ascent: source.ascent,
    line_height: source.line_height,
    width_of: (text) => source.width(text),
    glyph,
    get version() {
      return version
    },
  }
}
