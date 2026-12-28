import { GLYPHS as LOWER } from './font8x8-lower.js'
import { GLYPHS as SYMBOLS } from './font8x8-symbols.js'
import { GLYPHS as UPPER } from './font8x8-upper.js'
export const GLYPH_WIDTH = 8, GLYPH_HEIGHT = 8
// Wire note: one byte per row, MSB is the leftmost pixel.
const FIRST = 32, LAST = 126
const FONT8X8 = Uint8Array.from([...SYMBOLS, ...UPPER, ...LOWER])
export const glyph_rows = (code) => {
  const value = Number.isInteger(code) && code >= FIRST && code <= LAST ? code : FIRST
  const offset = (value - FIRST) * GLYPH_HEIGHT
  return FONT8X8.subarray(offset, offset + GLYPH_HEIGHT)
}
