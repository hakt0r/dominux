import { assert, test } from 'test:runner'
import { bar_model } from '../src/bar/model.js'
import { bar_draws, bar_layout, GAUGE_GLYPH_FADE, pack } from '../src/bar/paint.js'
import { tooltip_scene } from '../src/bar/tooltip.js'
import { gauge_hit, GAUGE_RADIUS_RATIO } from '../src/bar/geometry.js'
import { create_atlas } from '../src/bar/atlas.js'
import { DEFAULT_THEME, mix, palette_of } from '../src/bar/theme.js'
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

await test('the title zone sits between the left cluster and the monitoring cluster', () => {
  const layout = layout_of(model_of())
  assert.ok(layout.title_left < layout.title_right, 'the title owns a real center span')
  assert.ok(layout.title_right <= layout.history_x, 'the title ends before the sensor graph')
  assert.ok(layout.clock_x >= layout.history_x + layout.history_limit, 'the graph ends before the clock')
  assert.ok(layout.clock_x + layout.clock_width <= layout.gauge_left, 'the clock ends before the gauges')
  assert.ok(layout.gauge_left <= layout.gauge_right, 'the gauge band has extent')
  assert.ok(layout.gauge_right <= providers_left(layout), 'the gauges end before the provider strip')
})

await test('the sensor graph owns a slot and the clock has its own clear zone', () => {
  const layout = layout_of(model_of())
  assert.ok(layout.history_width > 0, 'the graph has width left of the clock')
  assert.ok(layout.clock !== '', 'the clock is shown in its own slot')
  assert.ok(layout.clock_x >= layout.history_x + layout.history_limit, 'the clock clears the graph')
  assert.ok(layout.clock_x + layout.clock_width <= layout.gauge_left, 'the clock does not reach the gauges')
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

await test('a hovered gauge tooltip renders below the bar, not over the strip', () => {
  const model = model_of(2)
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
  assert.equal(draws.overlay_rects.length, 0, 'the bar surface carries no tooltip overlay')
  assert.equal(draws.overlay_glyphs.length, 0)
  const scene = tooltip_scene({ atlas, layout, model, palette, width: 960, height: 24, position: 'top' })
  assert.ok(scene !== null)
  assert.equal(scene.text, 'Temperature 40 C')
  assert.ok(scene.box.y >= 24, 'the tooltip box sits just below the bar strip')
  assert.ok(scene.box.x >= 0 && scene.box.x + scene.box.width <= 960, 'the tooltip stays inside the strip')
  assert.ok(scene.glyphs.length > 0, 'the tooltip text is laid out inside the box')
  assert.equal(scene.pixels.length, scene.box.width * scene.box.height * 4)
})

await test('a gauge glow icon is centred and bright enough to read', () => {
  const palette = palette_of(DEFAULT_THEME)
  const model = model_of()
  const layout = layout_of(model)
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
  const color = pack(mix(palette.panel, palette.text, GAUGE_GLYPH_FADE))
  const glyph = draws.glyphs.find((entry) => entry.color === color)
  assert.ok(glyph !== undefined, 'the gauge glyph uses the readable contrast token')
  const slot = layout.gauge_slots.find((entry) => entry.label === 'C')
  assert.ok(slot !== undefined)
  assert.ok(Math.abs(glyph.x + glyph.width / 2 - slot.x) <= 1, 'the glyph is centred horizontally')
  assert.ok(Math.abs(glyph.y + glyph.height / 2 - slot.y) <= 1, 'the glyph is centred vertically')
  assert.ok(glyph.width <= 2 * (slot.radius - slot.half), 'the glyph fits inside the ring')
})

await test('every gauge shares one ring size, pitch and integer centre', () => {
  const layout = layout_of(model_of())
  const slots = layout.gauge_slots
  assert.ok(slots.length >= 3)
  const first = slots[0]
  for (let index = 0; index < slots.length; index++) {
    const slot = slots[index]
    assert.equal(slot.radius, first.radius, 'all gauges share one diameter')
    assert.equal(slot.half, first.half, 'all gauges share one stroke')
    assert.ok(Number.isInteger(slot.x), 'gauge centres land on integer pixels')
    assert.ok(slot.radius + slot.half < 12, 'the ring fits its pitch')
    if (index > 0) assert.ok(slot.x - slots[index - 1].x > 2 * (first.radius + first.half))
    assert.equal(gauge_hit(slots, slot.x, slot.y), slot, 'the glyph centre is hittable')
    assert.equal(gauge_hit(slots, slot.x, slot.y - first.radius - first.half - 6), null)
  }
})

await test('the gauge shader draws a dim track, anti-aliased arc and rounded caps', () => {
  const source_text = shader_source({ workgroup: 64, gauge_slots: 8, history_columns: 256, level_columns: 64 })
  assert.ok(source_text.includes('fn disc_coverage'), 'rounded end caps are separate discs')
  assert.ok(source_text.includes('1.0 - smoothstep(half - 0.75, half + 0.75'), 'the ring edges are anti-aliased')
  assert.ok(source_text.includes('let track = mix(params.bg.rgb, tint, 0.2)'), 'the empty track stays visible')
  assert.ok(source_text.includes('max(disc_coverage(point, start, half), disc_coverage(point, end, half))'))
  assert.ok(source_text.includes(`height * ${GAUGE_RADIUS_RATIO}`), 'the shader uses the shared radius ratio')
  assert.ok(source_text.includes('clamp(amount, 0.0, 1.0) * TAU'), 'the fill amount is clamped')
})

await test('a gauge glyph that cannot fit the ring is omitted', () => {
  const model = model_of()
  const layout = bar_layout({ width: 320, height: 8, model, scale: 1, tray: true, text: source() })
  const palette = palette_of(DEFAULT_THEME)
  const atlas = create_atlas(source())
  const draws = bar_draws({
    width: 320,
    height: 8,
    model,
    palette,
    scale: 1,
    tray: true,
    atlas,
    text: source(),
    layout,
  })
  const color = pack(mix(palette.panel, palette.text, GAUGE_GLYPH_FADE))
  assert.equal(draws.glyphs.filter((glyph) => glyph.color === color).length, 0)
})
await test('an empty dock reserves no dead band and the free width flows to the centre', () => {
  const model = model_of()
  const layout_of_count = (count) =>
    bar_layout({ width: 1920, height: 24, model, scale: 2, tray: true, dock_width: 96, dock_count: count, text: source() })
  const empty = layout_of_count(0), one = layout_of_count(1), full = layout_of_count(null)
  assert.equal(full.dock.width, 96, 'an unknown dock keeps the configured capacity')
  assert.equal(one.dock.width, 24, 'one docked icon occupies one slot')
  assert.equal(empty.dock.width, 0, 'an empty dock takes no bar width')
  assert.equal(empty.gauge_right, providers_left(empty) - empty.cluster_gap, 'gauges meet the providers directly')
  assert.equal(one.gauge_right, one.dock.x - one.cluster_gap)
  assert.equal(one.dock.x, providers_left(one) - one.cluster_gap - one.dock.width)
  assert.ok(empty.gauge_right > one.gauge_right && one.gauge_right > full.gauge_right)
  assert.ok(empty.history_x > one.history_x && one.history_x > full.history_x, 'the graph flows right')
  assert.ok(empty.title_right > one.title_right && one.title_right > full.title_right, 'the title span grows')
})
await test('the dynamic layout stays ordered and unclipped at 1920 and 2880', () => {
  const model = model_of()
  const cases = [[1920, 24, 2, 96], [1920, 61, 2.53, 243], [2880, 61, 2.53, 243]]
  for (const [width, height, scale, dock_width] of cases) {
    for (const dock_count of [0, 1, 4]) {
      const layout = bar_layout({ width, height, model, scale, tray: true, dock_width, dock_count, text: source() })
      assert.ok(layout.left_end <= layout.title_left, `${width}: left clears title`)
      assert.ok(layout.title_left <= layout.title_right, `${width}: title has a span`)
      assert.ok(layout.title_right <= layout.history_x, `${width}: title clears history`)
      assert.ok(layout.history_x + layout.history_width <= layout.clock_x, `${width}: history clears clock`)
      assert.ok(layout.clock_x + layout.clock_width <= layout.gauge_left, `${width}: clock clears gauges`)
      assert.ok(layout.gauge_left <= layout.gauge_right, `${width}: gauge band has extent`)
      assert.ok(layout.gauge_right <= layout.providers_left, `${width}: gauges clear the tray`)
      for (let index = 1; index < layout.slots.length; index++) {
        const previous = layout.slots[index - 1], slot = layout.slots[index]
        assert.ok(previous.x + previous.width <= slot.x, `${width}: provider slots are ordered`)
      }
      assert.ok(layout.slots[layout.slots.length - 1].x + layout.slots[layout.slots.length - 1].width <= layout.right_limit)
    }
  }
})

await test('the title is centred in the available span', () => {
  const model = { ...model_of(), title: 'xterm' }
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
  const title = draws.glyphs.filter((glyph) => glyph.color === pack(palette.dim) && glyph.x >= layout.title_left)
  assert.ok(title.length > 0)
  const width = atlas.width_of('xterm')
  const centered = Math.round(layout.title_left + (layout.title_right - layout.title_left - width) / 2)
  assert.equal(Math.min(...title.map((glyph) => glyph.x)), centered)
})
