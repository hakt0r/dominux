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
import { fake_source, files, registry_of, test_surface, tray_bar } from './bar-helpers.js'
await test('the notification indicator sits between identity and the sensor graph', () => {
  const palette = palette_of(DEFAULT_THEME)
  const model = bar_model({
    now: new Date(2026, 0, 2, 3, 4, 5),
    sensors: { user: 'user1', host: 'host1', cpu: 0.3 },
    elements: [{ id: 'notify', text: 'bell', tone: 'warn', badge: 2, pulse: true }],
    notify_summary: { count: 2, unread: 2, seq: 4, latest: { id: 1, app: 'mail', summary: 'hello' } },
  })
  assert.equal(model.notify.badge, 2)
  assert.equal(model.notify.count, 2)
  assert.equal(model.elements.length, 0, 'the bell is not a normal provider slot')
  const layout = bar_layout({
    width: 960,
    height: 24,
    model,
    scale: 2,
    tray: true,
    dock_width: 48,
    text: fake_source(),
  })
  assert.ok(layout.notify !== null)
  assert.ok(layout.left_end <= layout.notify.x, 'the bell follows identity')
  assert.ok(layout.notify.x + layout.notify.width <= layout.history_x, 'the bell precedes the graph')
  const atlas = create_atlas(fake_source())
  const draws = bar_draws({
    width: 960,
    height: 24,
    model,
    palette,
    scale: 2,
    tray: true,
    atlas,
    text: fake_source(),
    layout,
  })
  assert.ok(draws.rings.length >= 1, 'an unread pulse is a background ring')
})
await test('the draw list puts the gauge glyph watermarks inside the gauge cells', () => {
  const palette = palette_of(DEFAULT_THEME)
  const model = bar_model({
    now: new Date(2026, 0, 2, 3, 4, 5),
    sensors: { user: 'user1', host: 'host1', cpu: 0.3, memory: 0.4, net: 0.1, battery: { level: 0.5 }, temperature: 40 },
  })
  const width = 480
  const height = 24
  const source = fake_source()
  const atlas = create_atlas(source)
  const layout = bar_layout({ width, height, model, scale: 2, tray: true, text: source })
  const draws = bar_draws({ width, height, model, palette, scale: 2, tray: true, atlas, text: source, layout })
  const color = pack(mix(palette.panel, palette.text, 0.18))
  const pitch = gauge_pitch(height)
  const labels = ['C', 'M', 'T']
  labels.forEach((label, index) => {
    const center = layout.gauge_right - pitch * Math.floor(index / 2) - pitch / 2
    const found = draws.glyphs.find((glyph) =>
      glyph.color === color && Math.abs(glyph.x + glyph.width / 2 - center) <= 1
    )
    assert.ok(found !== undefined, `${label} watermark sits in its gauge cell`)
  })
})
await test('an open provider leaves a tab marker under its strip', async () => {
  const bar = await tray_bar()
  await bar.update()
  bar.set_active('bt')
  await bar.update()
  const layout = bar.layout()
  const palette = palette_of(DEFAULT_THEME)
  const atlas = create_atlas(bitmap_source(2))
  const draws = bar_draws({
    width: 960,
    height: 24,
    model: bar.model,
    palette,
    scale: 2,
    atlas,
    layout,
    tray: true,
    dock_width: 96,
  })
  const slot = layout.slots.find((entry) => entry.id === 'bt')
  const marker = draws.rects.find((rect) => rect.x === slot.x && rect.width === slot.width && rect.y >= 20)
  assert.ok(marker !== undefined, 'the active tab owns a bottom marker')
  assert.equal(marker.color, pack(palette.accent))
})
await test('hit-testing maps columns to provider, notify, dock and gauge clicks', async () => {
  const clicks = []
  const bar = await tray_bar({
    on_element: (id, x, window_y) => clicks.push([id, x, window_y]),
    registry: registry_of([
      { id: 'net', text: 'net', tone: 'accent', title: 'Network' },
      { id: 'bt', text: 'bt', tone: 'violet', title: 'Bluetooth' },
      { id: 'notify', text: 'bell', tone: 'warn', title: 'Notifications', badge: 2, pulse: true },
    ]),
  })
  await bar.update()
  const layout = bar.layout()
  const provider = layout.slots[0]
  assert.deepEqual(bar.hit_test(provider.x + 1), { kind: 'provider', id: 'bt' })
  assert.deepEqual(bar.hit_test(layout.dock.x + 1), { kind: 'dock' })
  assert.deepEqual(bar.hit_test(layout.notify.x + 1), { kind: 'provider', id: 'notify' })
  assert.equal(bar.hit_test(1), null)
  assert.deepEqual(bar.click(provider.x + 1, 11), { kind: 'provider', id: 'bt' })
  assert.deepEqual(clicks, [['bt', provider.x + 1, 11]])
})
await test('a long title is clipped before the provider strip and the clock', () => {
  const palette = palette_of(DEFAULT_THEME)
  const model = {
    left: [],
    workspaces: [],
    title: 'W'.repeat(120),
    gauges: [],
    clock: '12:00',
    day: '',
    elements: [{ id: 'net', text: 'net', tone: 'accent', title: 'Network' }],
  }
  const width = 400
  const height = 24
  const source = fake_source()
  const atlas = create_atlas(source)
  const layout = bar_layout({ width, height, model, scale: 1, tray: true, dock_width: 48, text: source })
  const draws = bar_draws({ width, height, model, palette, scale: 1, atlas, text: source, tray: true, dock_width: 48 })
  const title = draws.glyphs.filter((glyph) => glyph.color === pack(palette.dim))
  assert.ok(title.length > 0, 'the title is drawn where it fits')
  assert.ok(title.every((glyph) => glyph.x < layout.title_right), 'no title glyph starts past the provider zone')
})
await test('provider elements carry level, badge, pulse and stereo levels', () => {
  const summary = {
    count: 1,
    unread: 1,
    seq: 9,
    latest: { id: 3, app: 'mail', summary: 'hi', body: '', tone: 'accent' },
  }
  const model = bar_model({
    sensors: { cpu: 0.2 },
    elements: [
      {
        id: 'audio',
        text: 'A',
        tone: 'text',
        level: 0.3,
        levels: { sink: [0.2, 0.4], source: [0.5, 0.6] },
        badge: 2,
        pulse: true,
      },
      { id: 'notify', text: 'B', tone: 'warn', level: null, badge: 3, pulse: true },
    ],
    notify_summary: summary,
  })
  assert.equal(model.elements.length, 1, 'the bell is lifted out of the provider strip')
  const audio = model.elements[0]
  assert.equal(audio.level, 0.3)
  assert.deepEqual(audio.levels, { sink: [0.2, 0.4], source: [0.5, 0.6] })
  assert.equal(audio.badge, 2)
  assert.equal(audio.pulse, true)
  assert.equal(model.notify.badge, 3)
  assert.equal(model.notify.count, 1)
  assert.equal(model.notify.seq, 9)
  assert.equal(model.notify.latest.app, 'mail')
})
await test('a provider level draws a subtle ring behind its own icon', () => {
  const palette = palette_of(DEFAULT_THEME)
  const model = bar_model({
    sensors: { user: 'a', host: 'b' },
    elements: [
      { id: 'net', text: 'net', tone: 'text', level: 0.9 },
      { id: 'bt', text: 'bt', tone: 'good', level: 0.2 },
    ],
  })
  const layout = bar_layout({ width: 960, height: 24, model, scale: 2, tray: true, text: fake_source() })
  const atlas = create_atlas(fake_source())
  const draws = bar_draws({
    width: 960,
    height: 24,
    model,
    palette,
    scale: 2,
    tray: true,
    atlas,
    text: fake_source(),
    layout,
  })
  assert.equal(draws.rings.length, 2)
  assert.deepEqual(draws.rings[0].color, palette.good, 'the element tone overrides the ramp')
  assert.deepEqual(draws.rings[1].color, palette.bad, '0.9 is on the bad end of the ramp')
  assert.ok(draws.rings.every((ring) => ring.half < ring.radius), 'the ring is a thin arc, not a disc')
  assert.ok(draws.rings.every((ring) => ring.value >= 0 && ring.value <= 1))
})
await test('create_levels keeps a stereo ring per monitor', () => {
  const levels = create_levels({ rows: 4, columns: 3 })
  levels.push({ sink: [0.2, 0.4], source: [0.5, 0.6] })
  levels.push({ sink: [0.1, 0.3], source: [0.7, 0.9] })
  assert.equal(levels.head, 2)
  assert.ok(Math.abs(levels.value(0, 2) - 0.1) < 1e-6)
  assert.ok(Math.abs(levels.value(1, 2) - 0.3) < 1e-6)
  assert.ok(Math.abs(levels.value(2, 2) - 0.7) < 1e-6)
  assert.ok(Math.abs(levels.value(3, 2) - 0.9) < 1e-6)
  levels.push({ sink: null, source: null })
  assert.equal(levels.value(0, 0), 0)
})
await test('the notification marquee scrolls right in neon and fades before the tray', () => {
  const palette = palette_of(DEFAULT_THEME)
  const model = bar_model({
    now: new Date(2026, 0, 2, 3, 4, 5),
    sensors: { user: 'user1', host: 'host1' },
    title: 'xterm',
    elements: [{ id: 'notify', text: 'bell', tone: 'warn', badge: 1, pulse: true }],
    notify_summary: { count: 1, unread: 1, seq: 5, latest: { id: 1, app: 'mail', summary: 'hello' } },
  })
  const source = fake_source()
  const layout = bar_layout({ width: 960, height: 24, model, scale: 2, tray: true, text: source })
  const atlas = create_atlas(source)
  const marquee = { text: 'mail · hello', start: 0 }
  const full = pack(mix(palette.panel, palette.neon, 1))
  const early = bar_draws({
    width: 960,
    height: 24,
    model,
    palette,
    scale: 2,
    tray: true,
    atlas,
    text: source,
    layout,
    time: 0,
    marquee,
  })
  assert.ok(early.glyphs.some((glyph) => glyph.color === full), 'the marquee starts at full neon')
  const early_title = early.glyphs.filter((glyph) => glyph.x >= layout.title_left)
  assert.ok(!early_title.some((glyph) => glyph.color === pack(palette.dim)), 'the marquee replaces the normal title')
  const elapsed = (layout.title_right - MARQUEE_FADE - layout.title_left) / (MARQUEE_SPEED * 2)
  const late = bar_draws({
    width: 960,
    height: 24,
    model,
    palette,
    scale: 2,
    tray: true,
    atlas,
    text: source,
    layout,
    time: elapsed,
    marquee,
  })
  const marquee_glyphs = late.glyphs.filter((glyph) => glyph.x >= layout.title_left)
  assert.ok(marquee_glyphs.length > 0, 'the marquee is still on the strip mid-scroll')
  assert.ok(marquee_glyphs.every((glyph) => glyph.color !== full), 'the last 48 px dim the ink')
  assert.ok(marquee_glyphs.some((glyph) => glyph.color !== pack(palette.panel)), 'the faded ink is still visible')
  const after = bar_draws({
    width: 960,
    height: 24,
    model,
    palette,
    scale: 2,
    tray: true,
    atlas,
    text: source,
    layout,
    time: 99,
    marquee,
  })
  assert.ok(
    after.glyphs.some((glyph) => glyph.color === pack(palette.dim)),
    'the window title returns after the marquee exits',
  )
})
await test('a surface with no Vulkan adapter fails once, without a retry', async () => {
  const saved = globalThis.navigator
  let calls = 0
  const requestAdapter = async () => {
    calls += 1
    return null
  }
  globalThis.navigator = { gpu: { requestAdapter } }
  const surface = await create_shader_surface({ width: 32, height: 24, palette: {} }).catch((error) => error)
  globalThis.navigator = saved
  assert.equal(calls, 1)
  assert.equal(surface instanceof Error, true)
  assert.match(surface.message, /no Vulkan adapter/)
})
test('hover prewarm debounces a deliberate dwell and cancels on leave', () => {
  const timers = new Map()
  let next = 0
  const warmed = []
  let busy = false
  const warm = create_hover_warm({
    delay: 80,
    hit: (x) => (x < 100 ? 'net' : 'bt'),
    busy: () => busy,
    warm: (id) => warmed.push(id),
    setTimer: (fn) => {
      next += 1
      timers.set(next, fn)
      return next
    },
    clearTimer: (id) => timers.delete(id),
  })
  warm.move(10, 5)
  warm.move(20, 5)
  assert.equal(timers.size, 1, 'the same provider keeps one pending warm')
  warm.move(200, 5)
  assert.equal(timers.size, 1, 'switching provider cancels the old dwell')
  for (const [id, fn] of [...timers]) {
    timers.delete(id)
    fn()
  }
  assert.deepEqual(warmed, ['bt'])
  warm.move(10, 5)
  warm.leave()
  assert.equal(timers.size, 0, 'leaving the bar cancels the pending warm')
  warm.move(10, 5)
  busy = true
  warm.leave()
  warm.move(10, 5)
  assert.equal(timers.size, 0, 'an open menu suppresses hover warming')
})
