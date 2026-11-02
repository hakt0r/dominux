// bitmap — the 8x8 fallback face and the glyph rasteriser the launcher paints
// with. The bar does not blit pixels any more; it feeds the same ink shapes to
// the atlas, which the shader samples.

import { GLYPH_HEIGHT, GLYPH_WIDTH, glyph_rows } from '../backend/font8x8.js'

const GLYPH_STEP = GLYPH_WIDTH + 1

const length_of = (text) => Array.from(String(text)).length

export const text_width = (text, scale) => length_of(text) * GLYPH_STEP * scale

const write_pixel = (frame, width, height, x, y, color) => {
  if (x < 0 || y < 0 || x >= width || y >= height) return
  const at = (y * width + x) * 4
  frame[at] = color[2]
  frame[at + 1] = color[1]
  frame[at + 2] = color[0]
  frame[at + 3] = 0xff
}

const fill_rect = (frame, width, height, x, y, w, h, color) => {
  for (let row = y; row < y + h; row++) {
    for (let column = x; column < x + w; column++) write_pixel(frame, width, height, column, row, color)
  }
}

const draw_glyph = (frame, width, height, code, x, y, scale, color) => {
  const rows = glyph_rows(code)
  for (let row = 0; row < GLYPH_HEIGHT; row++) {
    const bits = rows[row]
    if (bits === 0) continue
    for (let column = 0; column < GLYPH_WIDTH; column++) {
      if ((bits & (1 << column)) === 0) continue
      fill_rect(frame, width, height, x + column * scale, y + row * scale, scale, scale, color)
    }
  }
}

const draw_text_limited = (frame, width, height, text, x, y, scale, color, limit) => {
  let cursor = x
  for (const character of String(text)) {
    if (cursor + GLYPH_WIDTH * scale > limit) break
    draw_glyph(frame, width, height, character.codePointAt(0), cursor, y, scale, color)
    cursor += GLYPH_STEP * scale
  }
  return cursor - x
}

export const draw_text = (frame, width, height, text, x, y, scale, color, limit = Infinity) =>
  draw_text_limited(frame, width, height, text, x, y, scale, color, limit)

const bitmap_ink = (character, scale) => {
  const rows = glyph_rows(character.codePointAt(0))
  const width = GLYPH_WIDTH * scale
  const height = GLYPH_HEIGHT * scale
  const coverage = new Uint8Array(width * height)
  for (let row = 0; row < GLYPH_HEIGHT; row++) {
    const bits = rows[row]
    if (bits === 0) continue
    for (let column = 0; column < GLYPH_WIDTH; column++) {
      if ((bits & (1 << column)) === 0) continue
      for (let dy = 0; dy < scale; dy++) {
        const from = (row * scale + dy) * width + column * scale
        coverage.fill(0xff, from, from + scale)
      }
    }
  }
  return { width, height, left: 0, top: height, advance: GLYPH_STEP * scale, coverage }
}

export const bitmap_source = (scale) => {
  const inks = new Map()
  return {
    line_height: GLYPH_HEIGHT * scale,
    ascent: GLYPH_HEIGHT * scale,
    fallback_advance: GLYPH_STEP * scale,
    width: (text) => text_width(text, scale),
    ink: (character) => {
      const cached = inks.get(character)
      if (cached !== undefined) return cached
      const ink = bitmap_ink(character, scale)
      inks.set(character, ink)
      return ink
    },
  }
}
