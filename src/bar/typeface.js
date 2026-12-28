import { env, readFile } from 'rt:io'
import { load_font } from './font/index.js'
import { bitmap_source } from './bitmap.js'
import { the_null } from '../async.js'
const CANDIDATES = Object.freeze([
  '/usr/share/fonts/SauceCodeProNerdFontMono-Regular.ttf',
  '/usr/share/fonts/truetype/SauceCodeProNerdFontMono-Regular.ttf',
  '/usr/local/share/fonts/SauceCodeProNerdFontMono-Regular.ttf',
])
const CUSTOM = env('DOMINUX_BAR_FONT')
export const font_candidates =
  () => (typeof CUSTOM === 'string' && CUSTOM !== '' ? [CUSTOM, ...CANDIDATES] : CANDIDATES)
const load_first = async (read) => {
  for (const path of font_candidates()) {
    const bytes = await read(path).catch(the_null)
    if (bytes instanceof Uint8Array && bytes.length > 0) return load_font(bytes)
  }
  return null
}
export const create_typeface = async ({ height = 24, scale = null, read = readFile } = {}) => {
  const font = await load_first(read)
  if (!(font instanceof Error) && font !== null) {
    const metrics = font.metrics(height)
    return {
      line_height: metrics.ascent + metrics.descent,
      ascent: metrics.ascent,
      width: (text) => font.measure(String(text ?? ''), height).width,
      ink: (character) => {
        const ink = font.glyph(String(character).codePointAt(0), height)
        return ink === null ? undefined : ink
      },
      draw: (frame, options) => font.draw(frame, { ...options, size: height }),
    }
  }
  return bitmap_source(scale ?? Math.max(1, Math.round(height / 16)))
}
