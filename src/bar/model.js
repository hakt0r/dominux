import { clock_text, day_text } from './format.js'
import { clamp01, level_color, palette_of } from './theme.js'
import { HISTORY_ROWS } from './history.js'

const TITLE_LIMIT = 56
const TEMP_FULL = 100
const PROVIDER_ORDER = Object.freeze(['audio', 'bt', 'net', 'energy', 'account'])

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
  const gauges = [
    gauge('C', cpu, palette, `CPU ${percent(cpu)}`),
    gauge('M', memory, palette, `Memory ${percent(memory)}`),
  ]
  if (typeof sensors.temperature === 'number') {
    gauges.push(gauge('T', sensors.temperature / TEMP_FULL, palette, `Temperature ${Math.round(sensors.temperature)} C`))
  }
  return gauges
}

// The load graph rows, shaderbar-style: every core, then memory and network.
// Network and energy draw their own levels behind their icons, so the graph
// carries no duplicate rows.
const series_of = (sensors) => {
  const cores = Array.isArray(sensors.cores) && sensors.cores.length > 0 ? sensors.cores : [sensors.cpu ?? 0]
  const extras = [sensors.memory ?? 0, sensors.net ?? 0]
  const coreRows = Math.max(1, HISTORY_ROWS - extras.length)
  return [...cores.slice(0, coreRows), ...extras].slice(0, HISTORY_ROWS).map(clamp01)
}

const count_of = (value) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.max(0, Math.trunc(parsed)) : 0
}

const pair_of = (value) =>
  Array.isArray(value) && value.length >= 2 ? [clamp01(value[0]), clamp01(value[1])] : null

const levels_of = (value) => {
  if (value === null || value === undefined || typeof value !== 'object') return null
  const sink = pair_of(value.sink)
  const source = pair_of(value.source)
  return sink === null && source === null ? null : { sink, source }
}

const element_of = (element) => ({
  id: String(element.id ?? ''),
  text: String(element.text ?? ''),
  tone: String(element.tone ?? 'text'),
  title: String(element.title ?? ''),
  level: element.level === null || element.level === undefined ? null : clamp01(element.level),
  levels: levels_of(element.levels),
  badge: count_of(element.badge),
  pulse: element.pulse === true,
})

const latest_of = (raw) => {
  if (raw === null || raw === undefined || typeof raw !== 'object') return null
  return {
    id: String(raw.id ?? ''),
    app: String(raw.app ?? ''),
    summary: String(raw.summary ?? ''),
    body: String(raw.body ?? ''),
    tone: String(raw.tone ?? 'text'),
  }
}

export const notify_of = (elements = [], summary = null) => {
  const found = elements.find((element) => String(element.id ?? '') === 'notify') ?? null
  if (found === null && summary === null) return null
  const report = summary ?? {}
  const count = count_of(report.count ?? found?.badge)
  const unread = count_of(report.unread ?? found?.badge)
  const latest = latest_of(report.latest)
  const derived_tone = latest?.tone === 'bad' ? 'bad' : unread > 0 ? 'warn' : 'text'
  const element = found === null
    ? {
      ...element_of({}),
      tone: derived_tone,
      title: 'Notifications',
      badge: count,
      pulse: count > 0 || unread > 0,
    }
    : element_of(found)
  return {
    ...element,
    count,
    unread,
    seq: report.seq ?? null,
    latest,
  }
}

const provider_rank = (element) => {
  const at = PROVIDER_ORDER.indexOf(String(element.id ?? ''))
  return at < 0 ? PROVIDER_ORDER.length : at
}

// The strip reads audio, bt, net, energy, account no matter how a provider
// registered: the registry is ordered, the bar owns the visual order.
const provider_elements = (list) =>
  list
    .filter((element) => String(element.id ?? '') !== 'notify')
    .map((element, index) => ({ element, index }))
    .sort((left, right) => provider_rank(left.element) - provider_rank(right.element) || left.index - right.index)
    .map(({ element }) => element_of(element))

const tooltip_text = (raw) => {
  if (typeof raw === 'string') return raw
  if (raw !== null && raw !== undefined && typeof raw === 'object') {
    return [raw.title, raw.description].filter((part) => part !== undefined && part !== null && String(part) !== '').map(String).join(' · ')
  }
  return ''
}

const STATUS_TONES = Object.freeze({ Active: 'text', NeedsAttention: 'warn', Passive: 'dim' })

export const normalize_icon = (entry) => ({
  key: String(entry.key ?? ''),
  icon: entry.icon ?? null,
  glyph: String(entry.glyph ?? ''),
  tone: String(entry.tone ?? STATUS_TONES[entry.status] ?? 'text'),
  title: String(entry.title ?? ''),
  tooltip: tooltip_text(entry.tooltip),
  attention: entry.attention ?? null,
  overlay: entry.overlay ?? null,
})

export const bar_model = ({
  sensors = {}, now = new Date(), title = '', workspaces = [], elements = [], icons = [],
  theme = {}, active_menu = '', hover_gauge = null, hover_icon = '', notify_summary = null,
} = {}) => {
  const palette = palette_of(theme)
  const list = Array.isArray(elements) ? elements : []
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
    elements: provider_elements(list),
    notify: notify_of(list, notify_summary),
    icons: icons.map(normalize_icon),
    active_menu: String(active_menu ?? ''),
    hover_gauge: Number.isInteger(hover_gauge) ? hover_gauge : null,
    hover_icon: String(hover_icon ?? ''),
    gauges: gauges_of(sensors, palette),
    series: series_of(sensors),
    clock: clock_text(now),
    day: day_text(now),
  }
}
