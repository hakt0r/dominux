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
const channel = (value, offset) => Number.parseInt(String(value).slice(offset, offset + 2), 16)
export const hex = (value) => [channel(value, 1), channel(value, 3), channel(value, 5)]
export const shade = (from, to, amount) => {
  const start = hex(from)
  const end = hex(to)
  const t = Math.max(0, Math.min(1, amount))
  return start.map((value, index) => Math.round(value + (end[index] - value) * t))
}
