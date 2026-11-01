import { clock_text, day_text } from './format.js'
import { clamp01, level_color, palette_of } from './theme.js'

const TITLE_LIMIT = 56
const BATTERY_FULL = 1
const TEMP_FULL = 100

const gauge = (label, value, palette) => ({
  label,
  value: clamp01(value),
  color: level_color(clamp01(value), palette),
})

const gauges_of = (sensors, palette) => {
  const gauges = [
    gauge('C', sensors.cpu ?? 0, palette),
    gauge('M', sensors.memory ?? 0, palette),
    gauge('N', sensors.net ?? 0, palette),
  ]
  if (sensors.battery !== null && sensors.battery !== undefined) {
    gauges.push(gauge('B', sensors.battery.level / BATTERY_FULL, palette))
  }
  if (typeof sensors.temperature === 'number') {
    gauges.push(gauge('T', sensors.temperature / TEMP_FULL, palette))
  }
  return gauges
}

export const bar_model = ({ sensors = {}, now = new Date(), title = '', workspaces = [], theme = {} } = {}) => {
  const palette = palette_of(theme)
  return {
    left: [
      { text: sensors.user ?? 'user', color: palette.accent },
      { text: '@', color: palette.dim },
      { text: sensors.host ?? 'dominux', color: palette.violet },
    ],
    workspaces: workspaces.map((workspace) => ({
      label: String(workspace.label ?? ''),
      focused: workspace.focused === true,
      urgent: workspace.urgent === true,
    })),
    title: String(title ?? '').slice(0, TITLE_LIMIT),
    gauges: gauges_of(sensors, palette),
    clock: clock_text(now),
    day: day_text(now),
  }
}
