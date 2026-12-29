import { readFile } from 'rt:io'
import { font_candidates } from '../bar/typeface.js'
import { load_font } from '../bar/font/index.js'
import { the_null } from '../async.js'
const first_bytes = async () => {
  for (const path of font_candidates()) {
    const bytes = await readFile(path).catch(the_null)
    if (bytes !== null && bytes.length > 0) return bytes
  }
  return null
}
export const face_of = (font) =>
  font === null ? null : {
    width: (text, size) => font.measure(String(text ?? ''), size).width,
    draw: (frame, width, height, text, x, y, size, color, limit = Infinity) => {
      const room = Math.round(limit - x)
      return room <= 0 || text === undefined || text === null || text === ''
        ? 0
        : font.draw(frame, { text: String(text), x, y, size, color, max_width: room, width, height }).width
    },
  }
export const load_greeter_assets = async () => {
  const bytes = await first_bytes()
  const font = bytes === null ? null : load_font(Uint8Array.from(bytes))
  return { face: font instanceof Error ? null : face_of(font) }
}
