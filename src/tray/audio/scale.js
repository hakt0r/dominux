// scale — PipeWire stores linear amplitude; the bar and the menu speak the
// cubic percentage that `pactl`/`wpctl` show. One mapping, both directions.

const MAX_PERCENT = 150
const PERCENT = 100
const ZERO = 0

const finite = (value) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : ZERO
}

export const clamp_percent = (value) => Math.max(ZERO, Math.min(MAX_PERCENT, Math.round(finite(value))))

export const percent_of = (linear) => {
  const amplitude = Math.max(ZERO, finite(linear))
  return Math.round(Math.cbrt(amplitude) * PERCENT)
}

export const volume_of = (percent) => {
  const cubic = clamp_percent(percent) / PERCENT
  return cubic ** 3
}

export const adjusted_percent = (linear, delta) => clamp_percent(percent_of(linear) + finite(delta))

export const adjusted_volume = (linear, delta) => volume_of(adjusted_percent(linear, delta))
