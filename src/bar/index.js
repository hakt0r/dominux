import { bitmap_source } from './bitmap.js'
import { create_atlas } from './atlas.js'
import { create_engine } from './engine.js'
import { create_history } from './history.js'
import { bar_model, normalize_icon } from './model.js'
import { bar_draws, bar_layout } from './paint.js'
import { model_key } from './dirty.js'
import { gauge_hit } from './geometry.js'
import { create_sensors } from './sensors.js'
import { DEFAULT_THEME } from './theme.js'

const EMPTY_SENSORS = Object.freeze({ user: 'user', host: 'dominux' })
const EMPTY_ICONS = Object.freeze([])
const EMPTY_GAUGES = Object.freeze([])
const SAMPLE_SECONDS = 1 / 30
const GAUGE_EASE_MS = 110
const GAUGE_EPSILON = 0.001
const the_error = (error) => error

const eased_gauges = (shown, target, alpha) =>
  target.map((gauge, index) => {
    const previous = shown[index]?.value ?? gauge.value
    return { ...gauge, value: previous + (gauge.value - previous) * alpha }
  })

const gauges_moving = (shown, target) =>
  target.some((gauge, index) => Math.abs((shown[index]?.value ?? gauge.value) - gauge.value) > GAUGE_EPSILON)

const same_icon = (left, right) =>
  left.key === String(right.key ?? '') &&
  left.icon === (right.icon ?? null) &&
  left.glyph === String(right.glyph ?? '') &&
  left.tone === String(right.tone ?? 'text')

const same_icons = (left, right) =>
  left.length === right.length && left.every((entry, index) => same_icon(entry, right[index]))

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
  let icons = []
  const elements_of = () => (tray && registry !== null ? registry.elements() : [])
  let model = bar_model({ sensors: EMPTY_SENSORS, now: new Date(clock()), title, theme, elements: elements_of() })
  let revision = model_key(model)
  let drawn_revision = -1
  let active_menu = ''
  let hover_gauge = null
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
    for (const slot of layout.sni.slots) {
      if (x >= slot.x && x < slot.x + slot.size) return { kind: 'sni', id: slot.key }
    }
    for (const slot of layout.slots) {
      if (x >= slot.x && x < slot.x + slot.width) return { kind: 'provider', id: slot.id }
    }
    const gauge = gauge_hit(layout.gauge_slots, x, y)
    if (gauge !== null) return { kind: 'gauge', index: gauge.index }
    if (layout.dock.width > 0 && x >= layout.dock.x && x < layout.dock.x + layout.dock.width) return { kind: 'dock' }
    if (x >= layout.clock_x && x < layout.clock_x + layout.clock_width) return { kind: 'clock' }
    return null
  }
  const hover = (x, y) => {
    const gauge = gauge_hit(layout_of().gauge_slots, x, y)
    const next = gauge === null ? null : gauge.index
    if (next === hover_gauge) return gauge
    hover_gauge = next
    adopt({ ...model, hover_gauge })
    return gauge
  }
  const click = (x, window_y, button = 1) => {
    hover(x, window_y)
    const hit = hit_test(x, window_y)
    if (hit?.kind === 'provider' && typeof on_element === 'function') {
      Promise.resolve(on_element(hit.id, x, window_y)).catch(the_error)
    }
    if (hit?.kind === 'sni' && typeof on_icon === 'function') {
      Promise.resolve(on_icon(hit.id, x, window_y, button)).catch(the_error)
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
    async update() {
      const snapshot = await sensors.read()
      if (tray && registry !== null) await registry.refresh().catch(the_error)
      adopt(bar_model({
        sensors: snapshot,
        now: new Date(clock()),
        title: model.title,
        workspaces: model.workspaces,
        elements: elements_of(),
        icons,
        theme,
        active_menu,
        hover_gauge,
      }))
      return sampled()
    },
    async frame(time = clock() / 1000) {
      let advanced = false
      if (time - last_sample >= SAMPLE_SECONDS) {
        history.push(model.series ?? [])
        last_sample = time
        advanced = true
      }
      const target = model.gauges ?? EMPTY_GAUGES
      const delta = shown_at === 0 ? 1 : Math.min(0.25, Math.max(0, time - shown_at))
      const alpha = 1 - Math.exp(-delta * 1000 / GAUGE_EASE_MS)
      shown_at = time
      shown_gauges = eased_gauges(shown_gauges, target, alpha)
      const moving = gauges_moving(shown_gauges, target)
      if (revision === drawn_revision && !advanced && !moving) return false
      const layout = layout_of()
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
      })
      const rendered = await surface.render({
        history, gauges: shown_gauges, draws, atlas, gauge_right: layout.gauge_right,
      })
      if (rendered !== false) drawn_revision = revision
      return rendered
    },
  }
}
