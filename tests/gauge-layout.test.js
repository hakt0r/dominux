import { assert, test } from 'test:runner'
import { bar_model } from '../src/bar/model.js'
import { bar_draws, bar_layout } from '../src/bar/paint.js'
import { gauge_hit } from '../src/bar/geometry.js'
import { create_atlas } from '../src/bar/atlas.js'
import { DEFAULT_THEME, palette_of } from '../src/bar/theme.js'
import { shader_source } from '../src/bar/shader.js'

const source = () => ({
  line_height: 16,
  ascent: 16,
  fallback_advance: 10,
  width: (text) => Array.from(String(text)).length * 10,
  ink: () => ({ width: 10, height: 10, left: 0, top: 10, advance: 10, coverage: new Uint8Array(100).fill(0xff) }),
})

const sensors = {
  user: 'user1',
  host: 'host1',
  cpu: 0.3,
  memory: 0.4,
  net: 0.1,
  battery: { level: 0.5 },
  temperature: 40,
}

const elements = [
  { id: 'net', text: 'net 75', tone: 'text' },
  { id: 'bt', text: 'bt', tone: 'violet' },
  { id: 'energy', text: 'bat 50', tone: 'good' },
]

const model_of = (hover_gauge = null) =>
  bar_model({ now: new Date(2026, 0, 2, 3, 4, 5), sensors, elements, hover_gauge })

const layout_of = (model, width = 960, height = 24) =>
  bar_layout({ width, height, model, scale: 2, tray: true, dock_width: 48, text: source() })

const providers_left = (layout) => Math.min(...layout.slots.map((slot) => slot.x))

await test('every gauge centre stays inside the gauge band, left of the providers', () => {
  const model = model_of()
  const layout = layout_of(model)
  assert.equal(layout.gauge_slots.length, model.gauges.length)
  assert.ok(layout.slots.length > 0)
  assert.ok(layout.gauge_right <= providers_left(layout), 'the gauge band ends left of the leftmost provider')
  assert.ok(layout.gauge_left <= layout.gauge_right)
  for (const slot of layout.gauge_slots) {
    assert.ok(slot.x >= layout.gauge_left && slot.x <= layout.gauge_right, `${slot.label} centre is inside the band`)
    assert.ok(slot.y >= 0 && slot.y <= layout.line_height + layout.y, `${slot.label} centre is on the bar`)
  }
})

await test('each gauge carries a semantic title and hit-tests at its own ring', () => {
  const model = model_of()
  const layout = layout_of(model)
  const titles = layout.gauge_slots.map((slot) => slot.title)
  assert.deepEqual(titles, ['CPU 30%', 'Memory 40%', 'Temperature 40 C'])
  for (const slot of layout.gauge_slots) {
    const hit = gauge_hit(layout.gauge_slots, slot.x + slot.radius, slot.y)
    assert.equal(hit.index, slot.index, `${slot.label} is hit at its own radius`)
  }
})

await test('the gauge arcs sit between the sensor graph and the title zone', () => {
  const layout = layout_of(model_of())
  assert.ok(layout.history_x + layout.history_width + 5 <= layout.gauge_left, 'the graph ends before the gauge band')
  assert.ok(layout.gauge_left <= layout.gauge_right, 'the gauge band has extent')
  assert.ok(layout.gauge_right <= layout.title_left, 'the gauge band ends before the title')
})

await test('the sensor graph owns a slot and the clock rides inside it', () => {
  const layout = layout_of(model_of())
  assert.ok(layout.history_width > 0, 'the graph has width between the bell and the gauges')
  assert.ok(layout.clock !== '', 'the clock is shown over the graph')
  assert.ok(layout.clock_x >= layout.history_x + 20, 'the clock is inset from the graph origin')
  assert.ok(
    layout.clock_x + layout.clock_width <= layout.history_x + layout.history_limit,
    'the clock stays on the graph',
  )
})

await test('the history shader spreads the live rows over the strip height', () => {
  const source_text = shader_source({ workgroup: 64, gauge_slots: 8, history_columns: 256, level_columns: 64 })
  assert.ok(source_text.includes('params.metrics.y'), 'the live row count reaches the shader')
  assert.ok(source_text.includes('u32(y * f32(rows) / height)'), 'each live row takes height/rows pixels')
  assert.ok(
    source_text.includes('params.view.x') && source_text.includes('params.view.y'),
    'the graph slot is uniform-driven',
  )
})

await test('the shader draws rings before glyphs and overlay glyphs last', () => {
  const source_text = shader_source({ workgroup: 64, gauge_slots: 8, history_columns: 256, level_columns: 64 })
  assert.ok(source_text.includes('fn sample_glyph'))
  assert.ok(
    source_text.indexOf('r < ring_total') < source_text.indexOf('i < icon_count'),
    'rings paint under every glyph',
  )
  assert.ok(
    source_text.indexOf('r < ring_total') < source_text.indexOf('i = glyph_split'),
    'rings paint before normal glyphs',
  )
  assert.ok(source_text.indexOf('i = rect_split') > source_text.indexOf('i = 0u; i < icon_count'))
  assert.ok(source_text.indexOf('i = glyph_split') > source_text.indexOf('i = rect_split'))
  assert.ok(source_text.includes('params.view.x'), 'the history graph is offset to its layout slot')
})

await test('a hovered gauge draws its title over a background rect', () => {
  const model = model_of(1)
  const layout = layout_of(model)
  const palette = palette_of(DEFAULT_THEME)
  const atlas = create_atlas(source())
  const draws = bar_draws({
    width: 960,
    height: 24,
    model,
    palette,
    scale: 2,
    tray: true,
    atlas,
    text: source(),
    layout,
  })
  assert.equal(draws.overlay_rects.length, 1)
  assert.ok(draws.overlay_glyphs.length > 0, 'the tooltip text is drawn after its background')
  assert.deepEqual(draws.rects.length, 0)
})
