import { clock_text, day_text } from './format.js'
import { clamp01, level_color, palette_of } from './theme.js'
import { HISTORY_ROWS } from './history.js'

const TITLE_LIMIT = 56
const BATTERY_FULL = 1
const TEMP_FULL = 100

const gauge = (label, value, palette, title) => ({
  label,
  value: clamp01(value),
  color: level_color(clamp01(value), palette),
  title,
})

const percent = (value) => `${Math.round(clamp01(value) * 100)}%`

const gauges_of = (sensors, palette) => {
  const cpu = sensors.cpu ?? 0
  const memory = sensors.memory ?? 0
  const net = sensors.net ?? 0
  const gauges = [
    gauge('C', cpu, palette, `CPU ${percent(cpu)}`),
    gauge('M', memory, palette, `Memory ${percent(memory)}`),
    gauge('N', net, palette, `Network ${percent(net)}`),
  ]
  if (sensors.battery !== null && sensors.battery !== undefined) {
    const level = sensors.battery.level / BATTERY_FULL
    gauges.push(gauge('B', level, palette, `Battery ${percent(level)}`))
  }
  if (typeof sensors.temperature === 'number') {
    gauges.push(gauge('T', sensors.temperature / TEMP_FULL, palette, `Temperature ${Math.round(sensors.temperature)} C`))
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

export const normalize_icon = (entry) => ({
  key: String(entry.key ?? ''),
  icon: entry.icon ?? null,
  glyph: String(entry.glyph ?? ''),
  tone: String(entry.tone ?? 'text'),
})

export const bar_model = ({ sensors = {}, now = new Date(), title = '', workspaces = [], elements = [], icons = [], theme = {}, active_menu = '', hover_gauge = null } = {}) => {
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
    hover_gauge: Number.isInteger(hover_gauge) ? hover_gauge : null,
    gauges: gauges_of(sensors, palette),
    series: series_of(sensors),
    clock: clock_text(now),
    day: day_text(now),
  }
}
