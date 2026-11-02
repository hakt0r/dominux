import { create_engine } from './engine.js'
import { create_shader_surface } from './gpu.js'
import { create_history } from './history.js'
import { bar_model } from './model.js'
import { bar_layout, paint_overlay } from './paint.js'
import { create_sensors } from './sensors.js'
import { DEFAULT_THEME } from './theme.js'

const EMPTY_SENSORS = Object.freeze({ user: 'user', host: 'dominux' })
const SAMPLE_SECONDS = 1 / 30
const the_error = (error) => error

export const create_bar = async ({
  width = 1920,
  height = 24,
  title = '',
  theme = DEFAULT_THEME,
  sensors = create_sensors(),
  clock = () => Date.now(),
  scale = null,
  shader = true,
  registry = null,
  tray = true,
  dock_width = 0,
  on_element = null,
  on_icon = null,
  text = null,
} = {}) => {
  const engine = create_engine({ width, height, theme, scale, tray, dock_width, text })
  let surface = shader
    ? await create_shader_surface({ width: engine.width, height: engine.height, palette: engine.palette })
    : null
  // A lost/failed readback comes back as a zeroed frame; without this the bar
  // paints black. The panel pixel at (0,0) is never black, so it is a cheap
  // health check for the whole surface.
  const shader_frame_ok = (pixels) => pixels[0] + pixels[1] + pixels[2] > 0
  const drop_shader = () => {
    if (surface === null) return
    console.error('dominux bar: wgpu readback is black; using the software field')
    if (typeof surface.destroy === 'function') surface.destroy()
    surface = null
  }
  const history = create_history()
  let icons = []
  const elements_of = () => (tray && registry !== null ? registry.elements() : [])
  let model = bar_model({ sensors: EMPTY_SENSORS, now: new Date(clock()), title, theme, elements: elements_of() })
  let active_menu = ''
  let last_sample = -Infinity

  const sampled = () => ({ ...model, history })
  const layout_of = () => bar_layout({
    width: engine.width, height: engine.height, model, scale: engine.scale, tray, dock_width, text,
  })
  const hit_test = (x) => {
    const layout = layout_of()
    for (const slot of layout.sni.slots) {
      if (x >= slot.x && x < slot.x + slot.size) return { kind: 'sni', id: slot.key }
    }
    for (const slot of layout.slots) {
      if (x >= slot.x && x < slot.x + slot.width) return { kind: 'provider', id: slot.id }
    }
    if (layout.dock.width > 0 && x >= layout.dock.x && x < layout.dock.x + layout.dock.width) return { kind: 'dock' }
    if (x >= layout.clock_x && x < layout.clock_x + layout.clock_width) return { kind: 'clock' }
    return null
  }
  const click = (x, window_y, button = 1) => {
    const hit = hit_test(x)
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
    click,
    layout: layout_of,
    dock_rect() {
      const dock = layout_of().dock
      return dock.width > 0 ? { x: dock.x, width: dock.width } : null
    },
    engine,
    get backend() {
      return surface === null ? 'software' : surface.backend
    },
    get model() {
      return sampled()
    },
    set_status(status = {}) {
      const next = { ...model }
      if (status.title !== undefined) next.title = String(status.title ?? '').slice(0, 56)
      if (Array.isArray(status.workspaces)) next.workspaces = status.workspaces
      model = next
    },
    set_icons(next = []) {
      icons = Array.isArray(next) ? next : []
      model = { ...model, icons: icons.map((entry) => ({
        key: String(entry.key ?? ''),
        icon: entry.icon ?? null,
        glyph: String(entry.glyph ?? ''),
        tone: String(entry.tone ?? 'text'),
      })) }
    },
    set_active(id = '') {
      const next = String(id ?? '')
      if (next === active_menu) return
      active_menu = next
      model = { ...model, active_menu }
    },
    async update() {
      const snapshot = await sensors.read()
      if (tray && registry !== null) await registry.refresh().catch(the_error)
      model = bar_model({
        sensors: snapshot,
        now: new Date(clock()),
        title: model.title,
        workspaces: model.workspaces,
        elements: elements_of(),
        icons,
        theme,
        active_menu,
      })
      return sampled()
    },
    async frame(time = clock() / 1000) {
      if (time - last_sample >= SAMPLE_SECONDS) {
        history.push(model.series ?? [])
        last_sample = time
      }
      const layout = layout_of()
      const next = { ...sampled(), gauge_right: layout.gauge_right }
      if (surface === null) return engine.render(next, history)
      // The arcs are painted by the overlay (they live at the tab edge now), so
      // the shader must run with an empty gauge set.
      const pixels = await surface.render({ ...next, gauges: [] })
      if (!shader_frame_ok(pixels)) {
        drop_shader()
        return engine.render(next, history)
      }
      const stamp = { tray, dock_width, text }
      return paint_overlay(pixels, engine.width, engine.height, next, engine.palette, engine.scale, stamp)
    },
  }
}
