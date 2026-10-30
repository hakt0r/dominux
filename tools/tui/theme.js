// theme — the one place for the launcher's colours, glyphs and wordmark.

import { mix, paint } from './ansi.js'

export const palette = Object.freeze({
  bg: '#08080f',
  surface: '#101018',
  panel: '#12121d',
  border: '#2a2a3d',
  borderActive: '#22d3ee',
  text: '#e7e7f2',
  dim: '#7c7c9c',
  accent: '#22d3ee',
  violet: '#a78bfa',
  pink: '#f472b6',
  good: '#4ade80',
  warn: '#fbbf24',
  bad: '#fb7185',
  selection: '#1b1740',
  selectedText: '#f8fafc',
})

export const glyphs = Object.freeze({
  tl: '╔', tr: '╗', bl: '╚', br: '╝', h: '═', v: '║',
  marker: '▸', dot: '•', arrow: '→', ok: '✓', fail: '✗',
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
  return t < 0.5
    ? mix(palette.accent, palette.violet, t * 2)
    : mix(palette.violet, palette.pink, (t - 0.5) * 2)
}

export const tagline = 'Vulkan-only X11 · no GL, no legacy, no noise'

export const logo = (width) => {
  const word = 'DOMINUX'
  const scale = width >= 88 ? 2 : 1
  const gap = ' '.repeat(scale)
  const rows = Array.from({ length: 5 }, () => '')
  for (let index = 0; index < word.length; index++) {
    const color = shade(index, word.length)
    for (let row = 0; row < 5; row++) {
      const pixels = [...FONT[word[index]][row]]
        .map((cell) => (cell === '█' ? '█'.repeat(scale) : ' '.repeat(scale)))
        .join('')
      rows[row] += paint(pixels, { color }) + (index === word.length - 1 ? '' : gap)
    }
  }
  return rows
}

export const wordmark = (text = 'DOMINUX') =>
  [...text].map((letter, index) => paint(letter, { color: shade(index, text.length), bold: true })).join('')
