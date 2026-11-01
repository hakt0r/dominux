import { create_engine } from './engine.js'
import { create_shader_surface } from './gpu.js'
import { bar_model } from './model.js'
import { paint_overlay } from './paint.js'
import { create_sensors } from './sensors.js'
import { DEFAULT_THEME } from './theme.js'

const EMPTY_SENSORS = Object.freeze({ user: 'user', host: 'dominux' })

export const create_bar = async ({
  width = 1920,
  height = 24,
  title = '',
  theme = DEFAULT_THEME,
  sensors = create_sensors(),
  clock = () => Date.now(),
  scale = null,
  shader = true,
} = {}) => {
  const engine = create_engine({ width, height, theme, scale })
  const surface = shader ? await create_shader_surface({ width: engine.width, height: engine.height, palette: engine.palette }) : null
  let model = bar_model({ sensors: EMPTY_SENSORS, now: new Date(clock()), title, theme })

  return {
    engine,
    get backend() {
      return surface === null ? 'software' : surface.backend
    },
    get model() {
      return model
    },
    resize(next_width, next_height) {
      engine.resize(next_width, next_height)
    },
    set_status(status = {}) {
      const next = { ...model }
      if (status.title !== undefined) next.title = String(status.title ?? '').slice(0, 56)
      if (Array.isArray(status.workspaces)) next.workspaces = status.workspaces
      model = next
    },
    async update() {
      const snapshot = await sensors.read()
      model = bar_model({ sensors: snapshot, now: new Date(clock()), title: model.title, workspaces: model.workspaces, theme })
      return model
    },
    async frame(time = clock() / 1000) {
      if (surface === null) return engine.render(model, time)
      const pixels = await surface.render(model, time)
      return paint_overlay(pixels, engine.width, engine.height, model, engine.palette, engine.scale)
    },
  }
}
