import { mix, paint } from './ansi.js'
import { PALETTE } from '../session/palette.js'
export const palette = PALETTE
export const glyphs = Object.freeze({
  tl: '╔',
  tr: '╗',
  bl: '╚',
  br: '╝',
  h: '═',
  v: '║',
  marker: '▸',
  dot: '•',
  arrow: '→',
  ok: '✓',
  fail: '✗',
})
const FONT = Object.freeze({
  D: ['████ ', '█   █', '█   █', '█   █', '████ '],
  O: [' ███ ', '█   █', '█   █', '█   █', ' ███ '],
  M: ['█   █', '██ ██', '█ █ █', '█   █', '█   █'],
  I: ['█████', '  █  ', '  █  ', '  █  ', '█████'],
  N: ['█   █', '██  █', '█ █ █', '█  ██', '█   █'],
  U: ['█   █', '█   █', '█   █', '█   █', ' ███ '],
  X: ['█   █', ' █ █ ', '  █  ', ' █ █ ', '█   █'],
})
const shade = (index, total) => {
  const t = total <= 1 ? 0 : index / (total - 1)
  return t < 0.5 ? mix(palette.accent, palette.violet, t * 2) : mix(palette.violet, palette.pink, (t - 0.5) * 2)
}
export const tagline = 'Vulkan-only X11 · no GL, no legacy, no noise'
const glyph_row = (letter, row, scale) =>
  [...FONT[letter][row]].map((cell) => (cell === '█' ? '█'.repeat(scale) : ' '.repeat(scale))).join('')
const logo_row = (word, row, scale, gap) =>
  [...word].map((letter, index) =>
    paint(glyph_row(letter, row, scale), { color: shade(index, word.length) }) +
    (index === word.length - 1 ? '' : gap)
  ).join('')
export const logo = (width) => {
  const word = 'DOMINUX'
  const scale = width >= 88 ? 2 : 1
  const gap = ' '.repeat(scale)
  return Array.from({ length: 5 }, (_, row) => logo_row(word, row, scale, gap))
}
export const wordmark = (text = 'DOMINUX') =>
  [...text].map((letter, index) => paint(letter, { color: shade(index, text.length), bold: true })).join('')
