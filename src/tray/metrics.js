const DEFAULT_HEIGHT = 24
const DEFAULT_MILLI = 1000
const DEFAULT_PAD = 8
const DEFAULT_MIN = 12
const DEFAULT_MAX = 512
const MIN_RATIO = 0.1
const MAX_RATIO = 8
const ICON_GAP_RATIO = 0.3
const ICON_GAP_MIN = 3

const the_number = (value, fallback) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

const clamp = (value, low, high) => Math.max(low, Math.min(high, value))

export const status_metrics = ({
  height = DEFAULT_HEIGHT,
  scaleMilli = DEFAULT_MILLI,
  pad = DEFAULT_PAD,
  min = DEFAULT_MIN,
  max = DEFAULT_MAX,
  dockWidth = 0,
} = {}) => {
  const ratio = clamp(the_number(scaleMilli, DEFAULT_MILLI) / DEFAULT_MILLI, MIN_RATIO, MAX_RATIO)
  const bar_height = Math.max(1, the_number(height, DEFAULT_HEIGHT))
  const room = Math.max(1, bar_height - the_number(pad, DEFAULT_PAD))
  const low = Math.max(1, Math.round(the_number(min, DEFAULT_MIN)))
  const high = Math.max(low, Math.round(the_number(max, DEFAULT_MAX)))
  const icon_size = clamp(Math.round(room * ratio), low, high)
  const icon_gap = Math.max(ICON_GAP_MIN, Math.round(icon_size * ICON_GAP_RATIO))
  const dock_base = Math.max(1, Math.round(bar_height))
  const width = Math.max(0, Math.round(the_number(dockWidth, 0)))
  const dock_slot = width > 0 ? Math.max(1, Math.min(dock_base, width)) : dock_base
  return Object.freeze({
    height: bar_height,
    scaleMilli: Math.round(ratio * DEFAULT_MILLI),
    icon_size,
    icon_gap,
    dock_slot,
    dock_gap: 0,
    dock_capacity: width > 0 ? Math.floor(width / dock_slot) : 0,
  })
}
