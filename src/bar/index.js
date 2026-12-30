import { bitmap_source } from './bitmap.js'
import { create_atlas } from './atlas.js'
import { create_engine } from './engine.js'
import { create_history } from './history.js'
import { create_levels } from './levels.js'
import { bar_model, normalize_icon, notify_of } from './model.js'
import { bar_draws, bar_layout, MARQUEE_SPEED } from './paint.js'
import { tooltip_scene } from './tooltip.js'
import { model_key } from './dirty.js'
import { gauge_hit } from './geometry.js'
import { create_sensors } from './sensors.js'
import { DEFAULT_THEME } from './theme.js'
const EMPTY_SENSORS = Object.freeze({ user: 'user', host: 'dominux' }),
  EMPTY_ICONS = Object.freeze([]),
  EMPTY_GAUGES = Object.freeze([])
const SAMPLE_SECONDS = 1 / 30, GAUGE_EASE_MS = 110, GAUGE_SETTLE = 0.01

const report_error = (error) => {
  console.error('dominux bar: click handler failed: ' + String(error && error.stack || error))
  return error
}
const eased_gauges = (shown, target, alpha) =>
  target.map((gauge, index) => {
    const previous = shown[index]?.value ?? gauge.value
    return { ...gauge, value: previous + (gauge.value - previous) * alpha }
  })
const gauges_differ = (shown, target, epsilon = 0) =>
  target.some((gauge, index) => Math.abs((shown[index]?.value ?? gauge.value) - gauge.value) > epsilon)
const same_icon = (left, right) =>
  left.key === String(right.key ?? '') && left.icon === (right.icon ?? null) &&
  left.glyph === String(right.glyph ?? '') && left.tone === String(right.tone ?? 'text') &&
  left.tooltip === String(right.tooltip ?? '') && left.attention === (right.attention ?? null) &&
  left.overlay === (right.overlay ?? null)
const same_icons = (left, right) =>
  left.length === right.length && left.every((entry, index) => same_icon(entry, right[index]))
const same_summary = (left, right) =>
  left === right ||
  (left !== null && left !== undefined && right !== null && right !== undefined && left.seq === right.seq &&
    left.count === right.count && left.unread === right.unread && left.latest?.id === right.latest?.id)
const marquee_text_of = (summary) => {
  const latest = summary?.latest
  if (latest === null || latest === undefined) return ''
  const app = String(latest.app ?? '').trim(), title = String(latest.summary ?? '').trim()
  return title === '' ? '' : app === '' ? title : `${app} · ${title}`
}
export const create_bar = async (
  {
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
    dock_count = null,
    on_element = null,
    on_icon = null,
    text = null,
    position = 'top',
  } = {},
) => {
  if (surface === null || surface === undefined) throw new Error('the bar needs a shader surface')
  const engine = create_engine({ width, height, theme, scale }),
    atlas = create_atlas(text ?? bitmap_source(engine.scale)),
    history = create_history(),
    levels = create_levels()
  let levels_active = false, icons = [], notify_summary = null, marquee = null, last_notify_seq = null
  const elements_of = () => (tray && registry !== null ? registry.elements() : []), initial_elements = elements_of()
  let notify_element = initial_elements.find((element) => String(element.id ?? '') === 'notify') ?? null
  let model = bar_model({ sensors: EMPTY_SENSORS, now: new Date(clock()), title, theme, elements: initial_elements })
  let revision = model_key(model), active_menu = '', hover_gauge = null, hover_icon = '', last_sample = -Infinity
  let shown_gauges = EMPTY_GAUGES, shown_at = null, layout_revision = -1, layout_dock = null, layout_cache = null
  let dock_icons = dock_count, tooltip_cache = null, tooltip_key = '', last_sensors = EMPTY_SENSORS
  const adopt = (next) => {
    const key = model_key(next)
    if (key === revision) return false
    model = next
    revision = key
    return true
  }
  const sync_elements = (push_levels = false) => {
    const elements = elements_of(),
      audio = elements.find((element) => String(element.id ?? '') === 'audio') ?? null
    notify_element = elements.find((element) => String(element.id ?? '') === 'notify') ?? null
    levels_active = audio?.levels !== null && audio?.levels !== undefined
    if (push_levels && levels_active) levels.push(audio.levels)
    return adopt(
      bar_model({
        sensors: last_sensors,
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
      }),
    )
  }
  if (tray && registry !== null && typeof registry.on_change === 'function') {
    registry.on_change(() => sync_elements())
  }
  const step_gauges = (time) => {
    const target = model.gauges ?? EMPTY_GAUGES
    if (shown_at === null) {
      shown_gauges = target
    } else if (gauges_differ(shown_gauges, target, GAUGE_SETTLE)) {
      const delta = Math.min(0.25, Math.max(0, time - shown_at))
      const alpha = 1 - Math.exp(-delta * 1000 / GAUGE_EASE_MS)
      const next = eased_gauges(shown_gauges, target, alpha)
      shown_gauges = gauges_differ(next, target, GAUGE_SETTLE) ? next : target
    } else {
      shown_gauges = target
    }
    shown_at = time
  }
  const expire_marquee = (layout, time) => {
    if (marquee === null) return
    const x = layout.title_left + Math.max(0, time - marquee.start) * MARQUEE_SPEED * engine.scale
    if (x >= layout.title_right) marquee = null
  }
  const sampled = () => ({ ...model, history })
  const layout_of = () => {
    if (layout_revision === revision && layout_dock === dock_icons) return layout_cache
    layout_cache = bar_layout({
      width: engine.width,
      height: engine.height,
      model,
      scale: engine.scale,
      tray,
      dock_width,
      dock_count: dock_icons,
      text,
    })
    layout_revision = revision
    layout_dock = dock_icons
    return layout_cache
  }
  const tooltip_of_bar = () => {
    const key = `${revision}:${dock_icons}:${hover_gauge}:${hover_icon}`
    if (key === tooltip_key) return tooltip_cache
    tooltip_key = key
    tooltip_cache = tooltip_scene({
      atlas,
      layout: layout_of(),
      model,
      palette: engine.palette,
      width: engine.width,
      height: engine.height,
      position,
    })
    return tooltip_cache
  }
  const hit_test = (x, y) => {
    const layout = layout_of(), notify = layout.notify
    if (notify !== null && x >= notify.x && x < notify.x + notify.width) return { kind: 'provider', id: 'notify' }
    for (const slot of layout.sni.slots) if (x >= slot.x && x < slot.x + slot.size) return { kind: 'sni', id: slot.key }
    for (const slot of layout.slots) {
      if (x >= slot.x && x < slot.x + slot.width) return { kind: 'provider', id: slot.id }
    }
    const gauge = gauge_hit(layout.gauge_slots, x, y)
    if (gauge !== null) return { kind: 'gauge', index: gauge.index }
    if (layout.dock.width > 0 && x >= layout.dock.x && x < layout.dock.x + layout.dock.width) return { kind: 'dock' }
    return null
  }
  const hover = (x, y) => {
    const layout = layout_of(), gauge = gauge_hit(layout.gauge_slots, x, y), next = gauge === null ? null : gauge.index
    const slot = layout.sni.slots.find((entry) => x >= entry.x && x < entry.x + entry.size) ?? null,
      next_icon = slot === null ? '' : slot.key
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
    tooltip: tooltip_of_bar,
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
    set_dock_count(count = 0) {
      const next = Math.max(0, Math.trunc(Number(count) || 0))
      if (next === dock_icons) return
      dock_icons = next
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
      last_sensors = await sensors.read()
      sync_elements(true)
      return sampled()
    },
    async frame(time = clock() / 1000) {
      if (time - last_sample >= SAMPLE_SECONDS) {
        history.push(model.series ?? [])
        last_sample = time
      }
      const layout = layout_of()
      expire_marquee(layout, time)
      step_gauges(time)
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
