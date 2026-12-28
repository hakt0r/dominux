import { assert, test } from 'test:runner'
import { clock_text, day_text } from '../src/bar/format.js'
import {
  core_samples,
  cpu_sample,
  cpu_usage,
  create_sensors,
  memory_sample,
  memory_used,
  network_rate,
  network_sample,
  temperature_c,
} from '../src/bar/sensors.js'
import { bar_model } from '../src/bar/model.js'
import { create_hover_warm } from '../src/bar/hover.js'
import { create_history } from '../src/bar/history.js'
import { gauge_pitch, gauge_zone } from '../src/bar/geometry.js'
import { bar_draws, bar_layout, MARQUEE_FADE, MARQUEE_SPEED, pack } from '../src/bar/paint.js'
import { create_levels } from '../src/bar/levels.js'
import { bitmap_source, text_width } from '../src/bar/bitmap.js'
import { create_atlas } from '../src/bar/atlas.js'
import { create_engine } from '../src/bar/engine.js'
import { create_bar } from '../src/bar/index.js'
import { create_shader_surface, write_params } from '../src/bar/gpu.js'
import { DEFAULT_THEME, mix, palette_of } from '../src/bar/theme.js'
import { focused_title, i3_frame, workspace_of } from '../src/bar/i3.js'
import { DEFAULT_CONFIG, normalize_config, parse_config, sample_config } from '../src/bar/config.js'
import { u32_at } from 'rt:x11/wire.js'

export const files = (entries) => {
  const table = new Map(Object.entries(entries))
  return {
    read: async (path) => (table.has(path) ? table.get(path) : ''),
    set: (path, value) => table.set(path, value),
  }
}

export const test_surface = (width, height) => ({
  backend: 'test',
  render: () => new Uint8Array(width * height * 4),
})

export const registry_of = (elements) => ({ elements: () => elements, refresh: async () => 0 })

export const tray_bar = (options = {}) =>
  create_bar({
    width: 960,
    height: 24,
    surface: test_surface(960, 24),
    tray: true,
    dock_width: 96,
    clock: () => Date.UTC(2026, 0, 1),
    sensors: { read: async () => ({ user: 'a', host: 'b' }) },
    registry: registry_of([
      { id: 'net', text: 'net', tone: 'accent', title: 'Network' },
      { id: 'bt', text: 'bt', tone: 'violet', title: 'Bluetooth' },
    ]),
    ...options,
  })

export const fake_source = () => ({
  line_height: 16,
  ascent: 16,
  fallback_advance: 10,
  width: (text) => Array.from(String(text)).length * 10,
  ink: () => ({ width: 10, height: 10, left: 0, top: 10, advance: 10, coverage: new Uint8Array(100).fill(0xff) }),
})
