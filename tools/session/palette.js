// palette — the dominux CI colours, shared by the launcher, the theme and the
// wallpaper. One source of truth: every surface imports this record.

export const PALETTE = Object.freeze({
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

export const hex = (value) => [
  Number.parseInt(String(value).slice(1, 3), 16),
  Number.parseInt(String(value).slice(3, 5), 16),
  Number.parseInt(String(value).slice(5, 7), 16),
]

export const shade = (from, to, amount) => {
  const start = hex(from)
  const end = hex(to)
  const t = Math.max(0, Math.min(1, amount))
  return start.map((channel, index) => Math.round(channel + (end[index] - channel) * t))
}
