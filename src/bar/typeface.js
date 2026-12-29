import { env, readFile } from 'rt:io'
import { load_font } from './font/index.js'
import { the_null } from '../async.js'
const FACE = 'SauceCodeProNerdFontMono-Regular.ttf'
const BASE_HEIGHT = 24, BASE_SIZE = 13, MIN_SIZE = 8, MAX_SIZE = 40
const SYSTEM = Object.freeze([
  '/usr/share/fonts/SauceCodeProNerdFontMono-Regular.ttf',
  '/usr/share/fonts/truetype/SauceCodeProNerdFontMono-Regular.ttf',
  '/usr/local/share/fonts/SauceCodeProNerdFontMono-Regular.ttf',
])
const home = () => env('HOME') ?? '/'
const data_home = () => env('XDG_DATA_HOME') || `${home()}/.local/share`
const source_root = () =>
  env('DOMINUX_ROOT')
    ? `${env('DOMINUX_ROOT')}/share/dominux`.replace(/\/$/, '')
    : new URL('../../', import.meta.url).pathname.replace(/\/$/, '')
const custom = () => env('DOMINUX_FONT') || env('DOMINUX_BAR_FONT')
export const font_candidates = () =>
  [
    custom(),
    `${data_home()}/fonts/dominux/${FACE}`,
    `${source_root()}/contrib/bundle/fonts/${FACE}`,
    ...SYSTEM,
  ].filter((path) => typeof path === 'string' && path !== '')
const load_first = async (read) => {
  for (const path of font_candidates()) {
    const bytes = await read(path).catch(the_null)
    if (bytes instanceof Uint8Array && bytes.length > 0) return load_font(bytes)
  }
  return null
}
export const typeface_size = (height, scale) => {
  const natural = Math.max(1, Math.round(height / 16))
  const wanted = Math.round(BASE_SIZE * (height / BASE_HEIGHT) * ((scale ?? natural) / natural))
  return Math.max(MIN_SIZE, Math.min(MAX_SIZE, wanted))
}
const renderer = (font, size) => {
  const metrics = font.metrics(size), line_height = Math.max(1, metrics.ascent + metrics.descent)
  const space = font.glyph(32, size)
  return {
    size,
    ascent: metrics.ascent,
    line_height,
    fallback_advance: space === null ? Math.max(1, Math.round(size / 2)) : space.advance,
    width: (text) => font.measure(String(text ?? ''), size).width,
    ink: (character) => font.glyph(String(character).codePointAt(0), size),
    draw: (frame, width, height, text, x, y, color, limit = Infinity) => {
      const room = Math.round(limit - x)
      if (room <= 0 || text === undefined || text === null || text === '') return 0
      return font.draw(frame, { text: String(text), x, y, size, color, max_width: room, width, height }).width
    },
  }
}
export const create_typeface = async ({ height = BASE_HEIGHT, scale = null, read = readFile } = {}) => {
  const font = await load_first(read)
  return font === null || font instanceof Error ? null : renderer(font, typeface_size(height, scale))
}
