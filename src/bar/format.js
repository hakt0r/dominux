import { clamp01 } from './theme.js'

const UNITS = Object.freeze(['B', 'K', 'M', 'G', 'T'])
const DECIMAL_BELOW = 10

export const pad2 = (value) => String(value).padStart(2, '0')

export const clock_text = (date) =>
  `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`

export const day_text = (date) =>
  `${date.getFullYear()}/${pad2(date.getMonth() + 1)}/${pad2(date.getDate())}`

export const bytes_text = (value) => {
  const bytes = Math.max(0, Number(value) || 0)
  let unit = 0
  let scaled = bytes
  while (scaled >= 1024 && unit < UNITS.length - 1) {
    scaled /= 1024
    unit += 1
  }
  const digits = unit === 0 ? 0 : scaled < DECIMAL_BELOW ? 1 : 0
  return `${scaled.toFixed(digits)}${UNITS[unit]}`
}

export const rate_text = (value) => `${bytes_text(value)}/s`

export const percent_text = (value) => `${Math.round(clamp01(value) * 100)}%`
