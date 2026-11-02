// typeface — the bar's text renderer. It loads the bundled SauceCodePro Nerd
// Font once and exposes the tiny interface `paint.js` draws through. A missing
// or unreadable face is not an error: the bar falls back to the bitmap font.

import { env, readFile } from 'rt:io'
import { load_font } from './font/index.js'

const FACE = 'SauceCodeProNerdFontMono-Regular.ttf'
const BASE_HEIGHT = 24
const BASE_SIZE = 13
const MIN_SIZE = 8
const MAX_SIZE = 40

const the_null = () => null

const home = () => env('HOME') ?? '/'
const data_home = () => env('XDG_DATA_HOME') || `${home()}/.local/share`
const source_root = () => (env('DOMINUX_ROOT') ? `${env('DOMINUX_ROOT')}/share/dominux` : new URL('../../', import.meta.url).pathname)

export const font_candidates = () =>
  [env('DOMINUX_FONT'), `${data_home()}/fonts/dominux/${FACE}`, `${source_root()}/contrib/bundle/fonts/${FACE}`]
    .filter((path) => typeof path === 'string' && path !== '')

const first_bytes = async () => {
  for (const path of font_candidates()) {
    const bytes = await readFile(path).catch(the_null)
    if (bytes !== null && bytes.length > 0) return bytes
  }
  return null
}

const size_of = (height, scale) => {
  const natural = Math.max(1, Math.round(height / 16))
  const wanted = Math.round(BASE_SIZE * (height / BASE_HEIGHT) * ((scale ?? natural) / natural))
  return Math.max(MIN_SIZE, Math.min(MAX_SIZE, wanted))
}

const renderer = (font, size) => {
  const metrics = font.metrics(size)
  const line_height = Math.max(1, metrics.ascent + metrics.descent)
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

export const create_typeface = async ({ height = BASE_HEIGHT, scale = null } = {}) => {
  const bytes = await first_bytes()
  if (bytes === null) return null
  const font = load_font(bytes)
  if (font instanceof Error) return null
  return renderer(font, size_of(height, scale))
}

export const typeface_size = size_of
