import { bitmap_source } from './bitmap.js'
import { create_atlas } from './atlas.js'
import { create_engine } from './engine.js'
import { create_history } from './history.js'
import { create_levels } from './levels.js'
import { bar_model, normalize_icon, notify_of } from './model.js'
import { bar_draws, bar_layout, MARQUEE_SPEED } from './paint.js'
import { model_key } from './dirty.js'
import { gauge_hit } from './geometry.js'
import { create_sensors } from './sensors.js'
import { DEFAULT_THEME } from './theme.js'

const EMPTY_SENSORS = Object.freeze({ user: 'user', host: 'dominux' })
const EMPTY_ICONS = Object.freeze([])
const EMPTY_GAUGES = Object.freeze([])
const SAMPLE_SECONDS = 1 / 30
const GAUGE_EASE_MS = 110
const the_error = (error) => error
const report_error = (error) => {
  console.error("dominux bar: click handler failed: " + String(error && error.stack || error))
  return error
}

const eased_gauges = (shown, target, alpha) =>
  target.map((gauge, index) => {
    const previous = shown[index]?.value ?? gauge.value
    return { ...gauge, value: previous + (gauge.value - previous) * alpha }
  })

const same_icon = (left, right) =>
  left.key === String(right.key ?? '') &&
  left.icon === (right.icon ?? null) &&
  left.glyph === String(right.glyph ?? '') &&
  left.tone === String(right.tone ?? 'text') &&
  left.tooltip === String(right.tooltip ?? '') &&
  left.attention === (right.attention ?? null) &&
  left.overlay === (right.overlay ?? null)

const same_icons = (left, right) =>
  left.length === right.length && left.every((entry, index) => same_icon(entry, right[index]))

const same_summary = (left, right) =>
  left === right ||
  (left !== null && left !== undefined && right !== null && right !== undefined &&
    left.seq === right.seq && left.count === right.count && left.unread === right.unread &&
    left.latest?.id === right.latest?.id)

const marquee_text_of = (summary) => {
  const latest = summary?.latest
  if (latest === null || latest === undefined) return ''
  const app = String(latest.app ?? '').trim()
  const title = String(latest.summary ?? '').trim()
  if (title === '') return ''
  return app === '' ? title : `${app} · ${title}`
}

export const create_bar = async ({
  width = 1920,
  height = 24,
  title = '',
  theme = DEFAULT_THEME,
  sensors = create_sensors(),
  clock = () => Date.now(),
  scale = null,
  surface = null,
  registry = null,
  tray = true,
  dock_width = 0,
  on_element = null,
  on_icon = null,
  text = null,
} = {}) => {
  if (surface === null || surface === undefined) throw new Error('the bar needs a shader surface')
  const engine = create_engine({ width, height, theme, scale })
  const atlas = create_atlas(text ?? bitmap_source(engine.scale))
  const history = create_history()
  const levels = create_levels()
  let levels_active = false
  let icons = []
  const elements_of = () => (tray && registry !== null ? registry.elements() : [])
  const initial_elements = elements_of()
  let notify_element = initial_elements.find((element) => String(element.id ?? '') === 'notify') ?? null
  let notify_summary = null
  let marquee = null
  let last_notify_seq = null
  let model = bar_model({ sensors: EMPTY_SENSORS, now: new Date(clock()), title, theme, elements: initial_elements })
  let revision = model_key(model)
  let active_menu = ''
  let hover_gauge = null
  let hover_icon = ''
  let last_sample = -Infinity
  let shown_gauges = EMPTY_GAUGES
  let shown_at = 0

  const adopt = (next) => {
    const key = model_key(next)
    if (key === revision) return false
    model = next
    revision = key
    return true
  }

  const sampled = () => ({ ...model, history })
  let layout_revision = -1
  let layout_cache = null
  const layout_of = () => {
    if (layout_revision === revision) return layout_cache
    layout_cache = bar_layout({
      width: engine.width, height: engine.height, model, scale: engine.scale, tray, dock_width, text,
    })
    layout_revision = revision
    return layout_cache
  }
  const hit_test = (x, y) => {
    const layout = layout_of()
    const notify = layout.notify
    if (notify !== null && x >= notify.x && x < notify.x + notify.width) return { kind: 'provider', id: 'notify' }
    for (const slot of layout.sni.slots) {
      if (x >= slot.x && x < slot.x + slot.size) return { kind: 'sni', id: slot.key }
    }
    for (const slot of layout.slots) {
      if (x >= slot.x && x < slot.x + slot.width) return { kind: 'provider', id: slot.id }
    }
    if (layout.notify !== null && x >= layout.notify.x && x < layout.notify.x + layout.notify.width) {
      return { kind: 'provider', id: 'notify' }
    }
    const gauge = gauge_hit(layout.gauge_slots, x, y)
    if (gauge !== null) return { kind: 'gauge', index: gauge.index }
    if (layout.dock.width > 0 && x >= layout.dock.x && x < layout.dock.x + layout.dock.width) return { kind: 'dock' }
    return null
  }
  const hover = (x, y) => {
    const layout = layout_of()
    const gauge = gauge_hit(layout.gauge_slots, x, y)
    const next = gauge === null ? null : gauge.index
    const slot = layout.sni.slots.find((entry) => x >= entry.x && x < entry.x + entry.size) ?? null
    const next_icon = slot === null ? '' : slot.key
    if (next === hover_gauge && next_icon === hover_icon) return gauge
    hover_gauge = next
    hover_icon = next_icon
    adopt({ ...model, hover_gauge, hover_icon })
    return gauge
  }
  const click = (x, window_y, button = 1) => {
    hover(x, window_y)
    const hit = hit_test(x, window_y)
    if (hit?.kind === 'provider' && typeof on_element === 'function') {
      Promise.resolve(on_element(hit.id, x, window_y)).catch(report_error)
    }
    if (hit?.kind === 'sni' && typeof on_icon === 'function') {
      Promise.resolve(on_icon(hit.id, x, window_y, button)).catch(report_error)
    }
    return hit
  }

  return {
    hit_test,
    hover,
    click,
    layout: layout_of,
    dock_rect() {
      const dock = layout_of().dock
      return dock.width > 0 ? { x: dock.x, width: dock.width } : null
    },
    engine,
    get backend() {
      return surface.backend
    },
    get model() {
      return sampled()
    },
    set_status(status = {}) {
      const next = { ...model }
      if (status.title !== undefined) next.title = String(status.title ?? '').slice(0, 56)
      if (Array.isArray(status.workspaces)) next.workspaces = status.workspaces
      adopt(next)
    },
    set_icons(next = []) {
      const list = Array.isArray(next) ? next : EMPTY_ICONS
      if (same_icons(model.icons ?? EMPTY_ICONS, list)) return
      icons = list
      adopt({ ...model, icons: list.map(normalize_icon) })
    },
    set_active(id = '') {
      const next = String(id ?? '')
      if (next === active_menu) return
      active_menu = next
      adopt({ ...model, active_menu })
    },
    set_notify(summary = null) {
      const next = summary === undefined ? null : summary
      if (same_summary(next, notify_summary)) return
      if (next !== null && next.seq !== last_notify_seq) {
        last_notify_seq = next.seq ?? null
        const text = marquee_text_of(next)
        marquee = text === '' ? null : { text, start: clock() / 1000 }
      }
      notify_summary = next
      adopt({ ...model, notify: notify_of(notify_element === null ? [] : [notify_element], next) })
    },
    async update() {
      const snapshot = await sensors.read()
      if (tray && registry !== null) await registry.refresh().catch(the_error)
      const elements = elements_of()
      notify_element = elements.find((element) => String(element.id ?? '') === 'notify') ?? null
      const audio = elements.find((element) => String(element.id ?? '') === 'audio') ?? null
      levels_active = audio?.levels !== null && audio?.levels !== undefined
      if (levels_active) levels.push(audio.levels)
      adopt(bar_model({
        sensors: snapshot,
        now: new Date(clock()),
        title: model.title,
        workspaces: model.workspaces,
        elements,
        icons,
        theme,
        active_menu,
        hover_gauge,
        hover_icon,
        notify_summary,
      }))
      return sampled()
    },
    async frame(time = clock() / 1000) {
      if (time - last_sample >= SAMPLE_SECONDS) {
        history.push(model.series ?? [])
        last_sample = time
      }
      // Sensors keep their own sampling rate; the strip presents the last
      // datapoint at the panel rate, so the field is always fresh to the eye.
      const target = model.gauges ?? EMPTY_GAUGES
      const delta = shown_at === 0 ? 1 : Math.min(0.25, Math.max(0, time - shown_at))
      const alpha = 1 - Math.exp(-delta * 1000 / GAUGE_EASE_MS)
      shown_at = time
      shown_gauges = eased_gauges(shown_gauges, target, alpha)
      const layout = layout_of()
      if (marquee !== null && layout.title_left + Math.max(0, time - marquee.start) * MARQUEE_SPEED * engine.scale >= layout.title_right) {
        marquee = null
      }
      const draws = bar_draws({
        width: engine.width,
        height: engine.height,
        model,
        palette: engine.palette,
        scale: engine.scale,
        text,
        atlas,
        tray,
        dock_width,
        layout,
        time,
        marquee,
      })
      return surface.render({
        history,
        gauges: shown_gauges,
        draws,
        atlas,
        gauge_right: layout.gauge_right,
        history_x: layout.history_x,
        history_width: layout.history_width,
        audio: layout.audio,
        levels: { data: levels.data, head: levels.head, active: levels_active },
      })
    },
  }
}
