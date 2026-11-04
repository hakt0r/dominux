const HEX = /^#?([0-9a-f]{6})$/i

export const clamp01 = (value) => Math.max(0, Math.min(1, Number(value) || 0))

export const rgb = (value) => {
  const match = HEX.exec(String(value))
  const packed = match === null ? 0 : Number.parseInt(match[1], 16)
  return [(packed >>> 16) & 0xff, (packed >>> 8) & 0xff, packed & 0xff]
}

export const mix = (from, to, amount) => {
  const t = clamp01(amount)
  return [
    Math.round(from[0] + (to[0] - from[0]) * t),
    Math.round(from[1] + (to[1] - from[1]) * t),
    Math.round(from[2] + (to[2] - from[2]) * t),
  ]
}

export const shade = (color, amount) => mix(color, [0, 0, 0], 1 - clamp01(amount))

export const level_color = (value, theme) =>
  value >= 0.85 ? theme.bad : value >= 0.6 ? theme.warn : theme.good

export const DEFAULT_THEME = Object.freeze({
  bg: '#08080f',
  panel: '#12121d',
  border: '#2a2a3d',
  accent: '#22d3ee',
  text: '#e7e7f2',
  dim: '#7c7c9c',
  violet: '#a78bfa',
  good: '#4ade80',
  warn: '#fbbf24',
  bad: '#fb7185',
  neon: '#eaff00',
})

export const palette_of = (overrides = {}) => {
  const merged = { ...DEFAULT_THEME, ...overrides }
  const out = {}
  for (const [key, value] of Object.entries(merged)) out[key] = Array.isArray(value) ? value : rgb(value)
  return out
}

export const resolve_theme = palette_of
