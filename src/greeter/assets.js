// assets — the bundled TrueType face, exposed with the tiny measure/draw
// interface the greeter painter uses. A missing font is not an error: the
// painter falls back to the bitmap glyphs.

import { readFile } from 'rt:io'
import { font_candidates } from '../bar/typeface.js'
import { load_font } from '../bar/font/index.js'

const the_null = () => null

const first_bytes = async () => {
  for (const path of font_candidates()) {
    const bytes = await readFile(path).catch(the_null)
    if (bytes !== null && bytes.length > 0) return bytes
  }
  return null
}

export const face_of = (font) => {
  if (font === null) return null
  return {
    width: (text, size) => font.measure(String(text ?? ''), size).width,
    draw: (frame, width, height, text, x, y, size, color, limit = Infinity) => {
      const room = Math.round(limit - x)
      if (room <= 0 || text === undefined || text === null || text === '') return 0
      return font.draw(frame, { text: String(text), x, y, size, color, max_width: room, width, height }).width
    },
  }
}

export const load_greeter_assets = async () => {
  const bytes = await first_bytes()
  const font = bytes === null ? null : load_font(bytes)
  return { face: font instanceof Error ? null : face_of(font) }
}
