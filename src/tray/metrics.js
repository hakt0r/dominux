const DEFAULT_HEIGHT = 24
const DEFAULT_MILLI = 1000
const DEFAULT_INSET = 1 / 3
const DEFAULT_MIN = 12
const DEFAULT_MAX = 512
const the_number = (value, fallback) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}
const clamp = (value, low, high) => Math.max(low, Math.min(high, value))
export const status_metrics = ({
  height = DEFAULT_HEIGHT,
  scaleMilli = DEFAULT_MILLI,
  pad = null,
  min = DEFAULT_MIN,
  max = DEFAULT_MAX,
  dockWidth = 0,
} = {}) => {
  const ratio = clamp(the_number(scaleMilli, DEFAULT_MILLI) / DEFAULT_MILLI, 0.1, 8)
  const bar_height = Math.max(1, the_number(height, DEFAULT_HEIGHT))
  const inset = pad === null || pad === undefined
    ? bar_height * DEFAULT_INSET
    : the_number(pad, bar_height * DEFAULT_INSET)
  const room = Math.max(1, bar_height - inset)
  const low = Math.max(1, Math.min(Math.round(the_number(min, DEFAULT_MIN)), Math.max(1, Math.floor(room))))
  const high = Math.max(low, Math.round(the_number(max, DEFAULT_MAX)))
  const icon_size = clamp(Math.round(room * ratio), low, high)
  const dock_base = Math.max(1, Math.round(bar_height))
  const width = Math.max(0, Math.round(the_number(dockWidth, 0)))
  const count = width > 0 ? Math.max(1, Math.round(width / dock_base)) : 0
  const dock_slot = width > 0 ? Math.max(1, Math.min(dock_base, Math.floor(width / count))) : dock_base
  return Object.freeze({
    height: bar_height,
    scaleMilli: Math.round(ratio * DEFAULT_MILLI),
    icon_size,
    icon_gap: Math.max(3, Math.round(icon_size * 0.3)),
    dock_slot,
    dock_gap: 0,
    dock_capacity: width > 0 ? Math.floor(width / dock_slot) : 0,
  })
}
