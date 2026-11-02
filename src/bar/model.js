import { clock_text, day_text } from './format.js'
import { clamp01, level_color, palette_of } from './theme.js'
import { HISTORY_ROWS } from './history.js'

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

// The load graph rows, shaderbar-style: every core, then memory, network, the
// hottest thermal zone and the battery.
const series_of = (sensors) => {
  const cores = Array.isArray(sensors.cores) && sensors.cores.length > 0 ? sensors.cores : [sensors.cpu ?? 0]
  const extras = [sensors.memory ?? 0, sensors.net ?? 0]
  if (typeof sensors.temperature === 'number') extras.push(sensors.temperature / TEMP_FULL)
  if (sensors.battery !== null && sensors.battery !== undefined) extras.push(sensors.battery.level)
  const coreRows = Math.max(1, HISTORY_ROWS - extras.length)
  return [...cores.slice(0, coreRows), ...extras].slice(0, HISTORY_ROWS).map(clamp01)
}

const element_of = (element) => ({
  id: String(element.id ?? ''),
  text: String(element.text ?? ''),
  tone: String(element.tone ?? 'text'),
  title: String(element.title ?? ''),
})

const normalize_icon = (entry) => ({
  key: String(entry.key ?? ''),
  icon: entry.icon ?? null,
  glyph: String(entry.glyph ?? ''),
  tone: String(entry.tone ?? 'text'),
})

export const bar_model = ({ sensors = {}, now = new Date(), title = '', workspaces = [], elements = [], icons = [], theme = {}, active_menu = '' } = {}) => {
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
    elements: elements.map(element_of),
    icons: icons.map(normalize_icon),
    active_menu: String(active_menu ?? ''),
    gauges: gauges_of(sensors, palette),
    series: series_of(sensors),
    clock: clock_text(now),
    day: day_text(now),
  }
}
