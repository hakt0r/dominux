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
import { bar_draws, bar_layout, GAUGE_GLYPH_FADE, MARQUEE_FADE, MARQUEE_SPEED, pack } from '../src/bar/paint.js'
import { create_levels } from '../src/bar/levels.js'
import { bitmap_source, text_width } from '../src/bar/bitmap.js'
import { create_atlas } from '../src/bar/atlas.js'
import { create_engine } from '../src/bar/engine.js'
import { create_bar } from '../src/bar/index.js'
import { create_shader_surface, write_params } from '../src/bar/gpu.js'
import { DEFAULT_THEME, mix, palette_of } from '../src/bar/theme.js'
import { gauge_half, gauge_radius } from '../src/bar/geometry.js'
import { focused_title, i3_frame, workspace_of } from '../src/bar/i3.js'
import { DEFAULT_CONFIG, normalize_config, parse_config, sample_config } from '../src/bar/config.js'
import { u32_at } from 'rt:x11/wire.js'
import { fake_source, files, registry_of, test_surface, tray_bar } from './bar-helpers.js'
await test('the notification indicator sits at the far right, past every provider', () => {
  const palette = palette_of(DEFAULT_THEME)
  const model = bar_model({
    now: new Date(2026, 0, 2, 3, 4, 5),
    sensors: { user: 'user1', host: 'host1', cpu: 0.3 },
    elements: [
      { id: 'audio', text: 'a', tone: 'text' },
      { id: 'bt', text: 'b', tone: 'violet' },
      { id: 'net', text: 'n', tone: 'text' },
      { id: 'energy', text: 'e', tone: 'good' },
      { id: 'notify', text: 'bell', tone: 'warn', badge: 2, pulse: true },
    ],
    notify_summary: { count: 2, unread: 2, seq: 4, latest: { id: 1, app: 'mail', summary: 'hello' } },
  })
  assert.equal(model.notify.badge, 2)
  assert.equal(model.notify.count, 2)
  assert.equal(model.elements.length, 4, 'the bell is not a normal provider slot')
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
  const last = layout.slots[layout.slots.length - 1]
  assert.ok(layout.notify.x > last.x + last.width, 'the bell is right of every provider')
  assert.ok(layout.notify.x > layout.left_end, 'the bell is no longer in the left cluster')
  assert.ok(layout.title_left >= layout.left_end, 'the title starts after the left cluster')
  assert.ok(layout.notify.x + layout.notify.width <= layout.right_limit, 'the bell keeps the right padding')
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
  const color = pack(mix(palette.panel, palette.text, GAUGE_GLYPH_FADE))
  const labels = ['C', 'M', 'T']
  labels.forEach((label, index) => {
    const slot = layout.gauge_slots[index]
    const found = draws.glyphs.find((glyph) =>
      glyph.color === color && Math.abs(glyph.x + glyph.width / 2 - slot.x) <= 1 &&
      Math.abs(glyph.y + glyph.height / 2 - slot.y) <= 1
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
  assert.ok(
    draws.rings.every((ring) => ring.radius === gauge_radius(24) && ring.half === gauge_half(24)),
    'provider rings are exact analogues of the sensor gauges',
  )
  assert.ok(draws.rings.every((ring) => ring.y === 24 / 2 - 0.5), 'rings share the sensor gauge centreline')
  assert.ok(draws.rings.every((ring) => ring.half < ring.radius), 'the ring is a thin arc, not a disc')
  assert.ok(draws.rings.every((ring) => ring.value >= 0 && ring.value <= 1))
})
await test('provider rings share one badge radius and stay inside the right padding at HiDPI', () => {
  const palette = palette_of(DEFAULT_THEME)
  const text = {
    line_height: 41,
    ascent: 32,
    fallback_advance: 20,
    width: (value) => Array.from(String(value)).length * 20,
    ink: () => ({ width: 18, height: 29, left: 1, top: 26, advance: 20, coverage: new Uint8Array(18 * 29).fill(0xff) }),
  }
  const model = bar_model({
    sensors: { user: 'a', host: 'b' },
    elements: [
      { id: 'audio', text: '󰖁 19', tone: 'text', level: 0.19 },
      { id: 'bt', text: '󰂲', tone: 'dim' },
      { id: 'net', text: '󰖪', tone: 'text', level: 0 },
      { id: 'energy', text: '󰂃', tone: 'good', level: 1 },
    ],
  })
  const layout = bar_layout({ width: 2880, height: 61, model, scale: 4, tray: true, dock_width: 243, text })
  const atlas = create_atlas(text)
  const draws = bar_draws({ width: 2880, height: 61, model, palette, scale: 4, atlas, text, layout, tray: true })
  assert.equal(draws.rings.length, 3, 'audio, net and energy carry a ring; bluetooth has no level')
  const first = draws.rings[0]
  assert.ok(draws.rings.every((ring) => ring.radius === first.radius && ring.half === first.half), 'one badge size')
  assert.equal(first.radius, gauge_radius(61), 'HiDPI provider rings use the sensor gauge radius')
  assert.equal(first.half, gauge_half(61), 'HiDPI provider rings use the sensor gauge stroke')
  for (const ring of draws.rings) {
    assert.ok(ring.x - ring.radius - ring.half >= 0, 'the ring stays on the bar')
    assert.ok(ring.x + ring.radius + ring.half <= layout.right_limit, 'the ring clears the right padding')
    assert.ok(Math.abs(ring.y - (layout.y + layout.line_height / 2)) < 1, 'the ring is centred in the strip')
  }
  const last = layout.slots[layout.slots.length - 1]
  assert.equal(last.x + last.width, layout.providers_right)
  assert.ok(layout.providers_right < layout.right_limit, 'the text leaves room for the ring')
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
await test('the session provider sits flush-left before the identity and still opens its menu', async () => {
  const clicks = []
  const bar = await tray_bar({
    registry: registry_of([
      { id: 'audio', text: 'a', tone: 'text', title: 'Audio' },
      { id: 'bt', text: 'b', tone: 'text', title: 'Bluetooth' },
      { id: 'net', text: 'n', tone: 'text', title: 'Network' },
      { id: 'energy', text: 'e', tone: 'text', title: 'Energy' },
      { id: 'account', text: '󰀄', tone: 'text', title: 'Account' },
    ]),
    on_element: (id, x, window_y) => clicks.push([id, x, window_y]),
  })
  await bar.update()
  bar.set_status({ workspaces: [{ label: '1', focused: true }, { label: '2', focused: false }] })
  await bar.update()
  const layout = bar.layout(), account = layout.slots.find((slot) => slot.id === 'account')
  assert.ok(account !== undefined)
  assert.equal(account.x, layout.pad, 'the session icon starts at the left padding')
  assert.ok(layout.slots.filter((slot) => slot.id !== 'account').every((slot) => slot.x > account.x + account.width))
  assert.equal(layout.identity_x, account.x + account.width + layout.gap, 'identity follows the session icon')
  assert.ok(layout.identity_end < layout.divider_x, 'the workspace divider follows the identity')
  assert.ok(layout.divider_x < layout.workspaces_x, 'workspaces follow the divider')
  assert.ok(layout.workspaces_x < layout.left_end, 'the left cluster ends after the workspaces')
  assert.deepEqual(bar.hit_test(account.x + 1, 5), { kind: 'provider', id: 'account' })
  assert.deepEqual(bar.click(account.x + 1, 5), { kind: 'provider', id: 'account' })
  assert.deepEqual(clicks, [['account', account.x + 1, 5]])
  const net = layout.slots.find((slot) => slot.id === 'net')
  assert.deepEqual(bar.hit_test(net.x + 1, 5), { kind: 'provider', id: 'net' })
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
