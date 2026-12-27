// bar — the pure half of the status strip: sensors, the model, the shaderbar
// port (load history + arcs) in the overlay, config, i3 IPC and the X11 request
// bytes. The live surface is exercised by the session tests.

import { test, assert } from 'test:runner'
import { day_text, clock_text } from '../src/bar/format.js'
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
import { bar_draws, bar_layout, pack, MARQUEE_SPEED, MARQUEE_FADE } from '../src/bar/paint.js'
import { create_levels } from '../src/bar/levels.js'
import { bitmap_source, text_width } from '../src/bar/bitmap.js'
import { create_atlas } from '../src/bar/atlas.js'
import { create_engine } from '../src/bar/engine.js'
import { create_bar } from '../src/bar/index.js'
import { create_shader_surface, write_params } from '../src/bar/gpu.js'
import { DEFAULT_THEME, mix, palette_of } from '../src/bar/theme.js'
import { i3_frame, workspace_of, focused_title } from '../src/bar/i3.js'
import { DEFAULT_CONFIG, normalize_config, parse_config, sample_config } from '../src/bar/config.js'
import { u32_at } from 'rt:x11/wire.js'

const files = (entries) => {
  const table = new Map(Object.entries(entries))
  return {
    read: async (path) => (table.has(path) ? table.get(path) : ''),
    set: (path, value) => table.set(path, value),
  }
}

await test('format prints the clock and the day', () => {
  const date = new Date(2026, 0, 2, 3, 4, 5)
  assert.equal(clock_text(date), '03:04:05')
  assert.equal(day_text(date), '2026/01/02')
})

await test('the /proc parsers read a cpu, memory and network sample', () => {
  const first = cpu_sample('cpu  100 0 100 800 0 0 0 0 0 0\n')
  assert.deepEqual(first, { total: 1000, idle: 800 })
  assert.equal(cpu_usage({ total: 1800, idle: 1400 }, first), 0.25)
  assert.equal(cpu_usage(first, null), 0)

  const cores = core_samples('cpu  100 0 100 800 0 0 0 0 0 0\ncpu0 50 0 50 400 0 0 0 0 0 0\ncpu1 50 0 50 400 0 0 0 0 0 0\n')
  assert.deepEqual(cores, [{ total: 500, idle: 400 }, { total: 500, idle: 400 }])

  const memory = memory_sample('MemTotal:       1000 kB\nMemAvailable:    250 kB\n')
  assert.deepEqual(memory, { total: 1000, available: 250 })
  assert.equal(memory_used(memory), 0.75)

  const net = network_sample('Inter-| Receive | Transmit\n wlan0: 1000 0 0 0 0 0 0 0 500 9 9 9 9 9 9 9\n')
  assert.deepEqual(net, { rx: 1000, tx: 500 })
  assert.deepEqual(network_rate({ rx: 3000, tx: 1000 }, net, 2), { rx: 1000, tx: 250 })
  assert.deepEqual(network_rate(net, null, 0), { rx: 0, tx: 0 })
  assert.equal(temperature_c('45000\n'), 45)
  assert.equal(temperature_c(''), null)
})

await test('create_sensors turns two samples into usage and rates', async () => {
  const table = files({
    '/proc/stat': 'cpu  100 0 100 800 0 0 0 0 0 0\ncpu0 50 0 50 400 0 0 0 0 0 0\n',
    '/proc/meminfo': 'MemTotal: 1000 kB\nMemAvailable: 250 kB\n',
    '/proc/net/dev': 'eth0: 1000 0 0 0 0 0 0 0 500 0 0 0 0 0 0 0\n',
    '/proc/sys/kernel/hostname': 'host1\n',
    '/sys/class/thermal/thermal_zone0/temp': '45000\n',
    '/sys/class/power_supply/BAT0/capacity': '80\n',
    '/sys/class/power_supply/BAT0/status': 'Discharging\n',
  })
  let at = 1000
  const sensors = create_sensors({
    read_file: (path) => table.read(path),
    read_dir: async () => [{ name: 'BAT0' }],
    env_of: () => 'user1',
    clock: () => at,
  })

  const first = await sensors.read()
  assert.equal(first.user, 'user1')
  assert.equal(first.host, 'host1')
  assert.equal(first.cpu, 0)
  assert.deepEqual(first.cores, [0])
  assert.equal(first.memory, 0.75)
  assert.equal(first.temperature, 45)
  assert.deepEqual(first.battery, { level: 0.8, charging: false })

  table.set('/proc/stat', 'cpu  200 0 200 1400 0 0 0 0 0 0\ncpu0 100 0 100 700 0 0 0 0 0 0\n')
  table.set('/proc/net/dev', 'eth0: 3000 0 0 0 0 0 0 0 1000 0 0 0 0 0 0 0\n')
  at += 1000
  const second = await sensors.read()
  assert.equal(second.cpu, 0.25)
  assert.equal(second.cores[0], 0.25)
  assert.equal(second.rx, 2000)
  assert.equal(second.tx, 500)
  assert.equal(second.net, 0.0025)
})

await test('the model carries identity, gauges, series and clock', () => {
  const now = new Date(2026, 5, 7, 8, 9, 10)
  const model = bar_model({
    now,
    title: 'xterm',
    sensors: {
      user: 'user1', host: 'host1', cpu: 0.2, cores: [0.1, 0.3], memory: 0.7, net: 0.1,
      temperature: 40, battery: { level: 0.5 },
    },
  })
  assert.deepEqual(model.left.map((part) => part.text), ['user1', '@', 'host1'])
  assert.equal(model.title, 'xterm')
  assert.equal(model.clock, '08:09:10')
  assert.equal(model.day, '2026/06/07')
  assert.deepEqual(model.gauges.map((gauge) => gauge.label), ['C', 'M', 'T'])
  assert.deepEqual(model.series.slice(0, 2), [0.1, 0.3], 'one row per core')
  const palette = palette_of(DEFAULT_THEME)
  assert.deepEqual(model.gauges[0].color, palette.good)
  assert.deepEqual(bar_model({ sensors: { cpu: 0.9 } }).gauges[0].color, palette.bad)
  assert.deepEqual(bar_model({ sensors: { cpu: 0.7 } }).gauges[0].color, palette.warn)
  assert.equal(bar_model({ sensors: {} }).notify, null, 'no provider means no notification indicator')
})

await test('the history ring wraps and keeps one row per series', () => {
  const history = create_history({ rows: 2, columns: 3 })
  history.push([1, 0.5])
  history.push([0.25, 0.75])
  assert.equal(history.head, 2)
  assert.equal(history.value(0, 2), 0.25)
  assert.equal(history.value(1, 2), 0.75)
  history.push([0.1, 0.2])
  history.push([0.9, 0.8])
  assert.equal(history.head, 1)
  assert.ok(Math.abs(history.value(0, 1) - 0.9) < 1e-6, 'a Float32 ring keeps the sample')
})

await test('the history ring reports the live rows, not the ring capacity', () => {
  const history = create_history({ rows: 8, columns: 4 })
  history.push([0.2, 0.4, 0.6])
  assert.equal(history.active, 3, 'three series rows were written')
  assert.equal(history.rows, 8, 'the ring keeps its full stride')
  history.push([])
  assert.equal(history.active, 0, 'an empty sample leaves no live rows')
})

await test('the shader uniform carries the live history rows and the graph slot', () => {
  const params = new ArrayBuffer(256)
  const floats = new Float32Array(params)
  const uints = new Uint32Array(params)
  const history = create_history({ rows: 8, columns: 4 })
  history.push([0.2, 0.4, 0.6])
  write_params(floats, uints, 960, 24, { history, history_x: 120, history_width: 256 })
  assert.equal(floats[5], 3, 'metrics.y is the live row count, not the 8-row capacity')
  assert.equal(floats[6], 1, 'metrics.z is the ring head')
  assert.equal(floats[52], 120, 'view.x is the graph origin')
  assert.equal(floats[53], 256, 'view.y is the graph width')
  write_params(floats, uints, 960, 24, { history: create_history({ rows: 8, columns: 4 }) })
  assert.equal(floats[5], 0, 'an unsampled ring draws no graph')
})

await test('the draw list carries every glyph, rect and icon the shader needs', () => {
  const palette = palette_of(DEFAULT_THEME)
  const model = bar_model({
    sensors: { user: 'a', host: 'b', cpu: 0.5, cores: [0.5], memory: 0.5, net: 0.5, temperature: 40, battery: { level: 0.4 } },
    title: 'hello',
  })
  const atlas = create_atlas(bitmap_source(2))
  const draws = bar_draws({ width: 480, height: 24, model, palette, scale: 2, atlas })
  assert.ok(draws.glyphs.length > 0, 'text is a list of glyph instances')
  assert.ok(draws.glyphs.every((glyph) => glyph.width <= 16 && glyph.height <= 16))
  assert.ok(draws.glyphs.some((glyph) => glyph.color === pack(palette.accent)), 'the identity keeps its tone')
  assert.equal(draws.icons.length, 0)
  assert.equal(text_width('abc', 2), 54)
  assert.equal(gauge_zone(5, 24), 84)
  assert.equal(gauge_pitch(24), 28)
})

await test('bitmap glyphs are not mirrored', () => {
  const ink = bitmap_source(1).ink('l')
  let left = 0
  let right = 0
  for (let y = 0; y < ink.height; y++) {
    for (let x = 0; x < ink.width; x++) {
      if (ink.coverage[y * ink.width + x] === 0) continue
      if (x < 4) left += 1
      else right += 1
    }
  }
  assert.ok(left > right, 'the stem of l sits on the left, so the bit order is LSB-first')
})

await test('the draw list covers the left content and the gauge cells', () => {
  const palette = palette_of(DEFAULT_THEME)
  const model = bar_model({
    now: new Date(2026, 0, 2, 3, 4, 5),
    sensors: { user: 'user1', host: 'host1', cpu: 0.3, memory: 0.4, net: 0.1, battery: { level: 0.5 }, temperature: 40 },
  })
  const width = 480
  const height = 24
  const atlas = create_atlas(bitmap_source(2))
  const layout = bar_layout({ width, height, model, scale: 2, tray: true })
  const draws = bar_draws({ width, height, model, palette, scale: 2, tray: true, atlas, layout })
  const zone = gauge_zone(model.gauges.length, height)
  assert.ok(draws.glyphs.some((glyph) => glyph.x < layout.gauge_right - zone), 'the identity and clock are glyphs')
  assert.ok(draws.glyphs.some((glyph) => glyph.x >= layout.gauge_right - zone), 'the gauge watermarks are glyphs')
})

await test('workspaces reach the model and are painted on the left', () => {
  const model = bar_model({
    now: new Date(2026, 0, 2),
    workspaces: [{ label: '1', focused: true }, { label: '2', urgent: true }, { label: '3', focused: false }],
  })
  assert.deepEqual(model.workspaces.map((workspace) => workspace.label), ['1', '2', '3'])
  assert.equal(model.workspaces[0].focused, true)
  assert.equal(model.workspaces[1].urgent, true)

  const palette = palette_of(DEFAULT_THEME)
  const width = 320
  const height = 24
  const atlas = create_atlas(bitmap_source(2))
  const model_left = { left: [], title: '', gauges: [], workspaces: model.workspaces, clock: '', day: '' }
  const draws = bar_draws({ width, height, model: model_left, palette, scale: 2, atlas })
  assert.ok(draws.glyphs.length >= 3, 'every workspace label is a glyph run')
  assert.ok(draws.rects.length >= 1, 'the focused workspace gets its underline')
})

await test('the bar config clamps values and layers the CLI over the file', () => {
  const config = normalize_config(
    { height: 999, fps: 0, position: 'bottom', theme: { accent: '#00ff00', bogus: '#ffffff' } },
    { height: 32 },
  )
  assert.equal(config.height, 32, 'the CLI wins over the file')
  assert.equal(config.fps, 0, 'fps 0 means the panel rate')
  assert.equal(config.position, 'bottom')
  assert.deepEqual(config.theme, { accent: '#00ff00' })
  assert.equal(normalize_config({ position: 'left' }).position, 'top')
  assert.equal(normalize_config({ scale: -2 }).scale, 1)
  assert.equal(normalize_config({}).scale, null)
})

await test('a broken bar config is an error value, not a throw', () => {
  assert.ok(parse_config('{') instanceof Error)
  assert.ok(parse_config('[]') instanceof Error)
  assert.deepEqual(parse_config('{"height":30}'), { height: 30 })
  assert.deepEqual(JSON.parse(sample_config()), JSON.parse(JSON.stringify(DEFAULT_CONFIG)))
})

await test('the i3 IPC frame and workspace records are exact', () => {
  const frame = i3_frame(1, '[]')
  assert.equal(new TextDecoder().decode(frame.subarray(0, 6)), 'i3-ipc')
  assert.equal(u32_at(frame, 6), 2, 'payload length')
  assert.equal(u32_at(frame, 10), 1, 'request type')
  assert.equal(new TextDecoder().decode(frame.subarray(14)), '[]')
  assert.deepEqual(workspace_of({ num: 2, name: 'dev', focused: true, urgent: false }), {
    label: 'dev', focused: true, urgent: false,
  })
  assert.deepEqual(workspace_of({ num: 3 }), { label: '3', focused: false, urgent: false })
})

await test('the focused tree leaf supplies the window title', () => {
  const tree = { nodes: [{ nodes: [{ name: 'root', window: 1, focused: false }, { name: 'xterm', window: 2, focused: true }] }] }
  assert.equal(focused_title(tree), 'xterm')
  assert.equal(focused_title({ nodes: [{ name: 'no-window', focused: true }] }), '')
})

const test_surface = (width, height) => ({
  backend: 'test',
  render: () => new Uint8Array(width * height * 4),
})

await test('the engine resolves its size and create_bar keeps the status', async () => {
  const engine = create_engine({ width: 64, height: 16 })
  assert.equal(engine.width, 64)
  assert.equal(engine.height, 16)
  assert.equal(engine.scale, 1)
  assert.equal(engine.palette.accent.length, 3)

  const bar = await create_bar({
    width: 120,
    height: 24,
    surface: test_surface(120, 24),
    clock: () => Date.UTC(2026, 0, 1),
    sensors: { read: async () => ({ user: 'user1', host: 'host1', cpu: 0.3, memory: 0.4, net: 0.1 }) },
  })
  const model = await bar.update()
  assert.equal(model.left[0].text, 'user1')
  assert.equal(bar.backend, 'test')
  bar.set_status({ title: 'xterm', workspaces: [{ label: '2', focused: true }] })
  const withStatus = await bar.update()
  assert.equal(withStatus.title, 'xterm')
  assert.deepEqual(withStatus.workspaces.map((workspace) => workspace.label), ['2'])
  const pixels = await bar.frame(3)
  assert.equal(pixels.length, 120 * 24 * 4)
})

await test('the bar config clamps the tray and the dock width', () => {
  assert.equal(normalize_config({}).tray, true)
  assert.equal(normalize_config({}).dock_width, 96)
  assert.equal(normalize_config({ tray: false }).tray, false)
  assert.equal(normalize_config({ dock_width: -5 }).dock_width, 0)
  assert.equal(normalize_config({ dock_width: 999 }).dock_width, 512)
  assert.equal(normalize_config({}, { dock_width: 64 }).dock_width, 64)
  assert.equal(normalize_config({}, { tray: false }).tray, false)
})

const registry_of = (elements) => ({ elements: () => elements, refresh: async () => 0 })

const tray_bar = (options = {}) =>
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

await test('the strip reads left to right and right-aligns the providers', async () => {
  const bar = await tray_bar()
  await bar.update()
  const layout = bar.layout()
  assert.deepEqual(layout.slots.map((slot) => slot.id), ['bt', 'net'], 'the documented audio, bt, net order wins')
  const last = layout.slots[layout.slots.length - 1]
  assert.equal(last.x + last.width, layout.right_limit, 'providers own the right edge')
  assert.ok(layout.sni.x + layout.sni.width <= layout.dock.x, 'SNI icons sit left of the dock')
  assert.ok(layout.dock.x + layout.dock.width <= layout.slots[0].x, 'the dock sits left of the provider strip')
  assert.ok(layout.title_right <= layout.sni.x, 'the title never reaches the SNI strip')
  assert.ok(layout.clock_x >= layout.history_x, 'the clock is an overlay inside the graph')
  assert.ok(layout.clock_x + layout.clock_width <= layout.history_x + layout.history_width + 5, 'the clock stays on the graph')
  assert.equal(layout.dock.width, 96)
})

await test('the strip restores the documented provider order when the registry drifts', async () => {
  const bar = await tray_bar({
    registry: registry_of([
      { id: 'account', text: 'acct', tone: 'text', title: 'Account' },
      { id: 'energy', text: 'bat', tone: 'good', title: 'Energy' },
      { id: 'net', text: 'net', tone: 'accent', title: 'Network' },
      { id: 'bt', text: 'bt', tone: 'violet', title: 'Bluetooth' },
      { id: 'audio', text: 'audio', tone: 'text', title: 'Audio' },
    ]),
  })
  await bar.update()
  const order = ['audio', 'bt', 'net', 'energy', 'account']
  assert.deepEqual(bar.model.elements.map((element) => element.id), order, 'the model reads in the documented order')
  const layout = bar.layout()
  assert.deepEqual(layout.slots.map((slot) => slot.id), order, 'the strip reads in the documented order')
  const last = layout.slots[layout.slots.length - 1]
  assert.equal(last.x + last.width, layout.right_limit, 'the provider strip stays right-aligned')
  for (let index = 1; index < layout.slots.length; index++) {
    assert.ok(layout.slots[index - 1].x < layout.slots[index].x, `${order[index]} follows ${order[index - 1]}`)
  }
})

await test('a sensor frame carries live graph rows spread over the strip', async () => {
  let captured = null
  const surface = { backend: 'test', render: (model) => { captured = model; return true } }
  const bar = await create_bar({
    width: 960,
    height: 24,
    surface,
    clock: () => Date.UTC(2026, 0, 1),
    sensors: { read: async () => ({ user: 'a', host: 'b', cpu: 0.5, cores: [0.2, 0.4], memory: 0.6, net: 0.1 }) },
  })
  await bar.update()
  assert.equal(await bar.frame(1), true)
  assert.equal(captured.history.active, 4, 'two cores plus memory and network are live rows')
  assert.ok(captured.history.head > 0, 'the frame pushed a sample')
  assert.ok(Array.from(captured.history.data).some((value) => value > 0), 'the ring holds sensor values')
  assert.ok(captured.history_width > 0, 'the graph owns a non-empty slot')
  assert.ok(captured.history_x >= 0, 'the graph has a left origin')
  const rows = captured.history.active
  const bands = new Set()
  for (let y = 0; y < 24; y++) bands.add(Math.min(rows - 1, Math.floor(y * rows / 24)))
  assert.equal(bands.size, rows, 'every live row maps to at least one pixel row')
  assert.ok(bar.layout().gauge_right > captured.history_x + 5 + captured.history_width, 'the gauges follow the graph')
})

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
  const layout = bar_layout({ width: 960, height: 24, model, scale: 2, tray: true, dock_width: 48, text: fake_source() })
  assert.ok(layout.notify !== null)
  assert.ok(layout.left_end <= layout.notify.x, 'the bell follows identity')
  assert.ok(layout.notify.x + layout.notify.width <= layout.history_x, 'the bell precedes the graph')
  const atlas = create_atlas(fake_source())
  const draws = bar_draws({ width: 960, height: 24, model, palette, scale: 2, tray: true, atlas, text: fake_source(), layout })
  assert.ok(draws.rings.length >= 1, 'an unread pulse is a background ring')
})

const fake_source = () => ({
  line_height: 16,
  ascent: 16,
  fallback_advance: 10,
  width: (text) => Array.from(String(text)).length * 10,
  ink: () => ({ width: 10, height: 10, left: 0, top: 10, advance: 10, coverage: new Uint8Array(100).fill(0xff) }),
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
    const found = draws.glyphs.find((glyph) => glyph.color === color && Math.abs(glyph.x + glyph.width / 2 - center) <= 1)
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
  const draws = bar_draws({ width: 960, height: 24, model: bar.model, palette, scale: 2, atlas, layout, tray: true, dock_width: 96 })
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
    left: [], workspaces: [], title: 'W'.repeat(120), gauges: [], clock: '12:00', day: '',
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
  const summary = { count: 1, unread: 1, seq: 9, latest: { id: 3, app: 'mail', summary: 'hi', body: '', tone: 'accent' } }
  const model = bar_model({
    sensors: { cpu: 0.2 },
    elements: [
      { id: 'audio', text: 'A', tone: 'text', level: 0.3, levels: { sink: [0.2, 0.4], source: [0.5, 0.6] }, badge: 2, pulse: true },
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
  const draws = bar_draws({ width: 960, height: 24, model, palette, scale: 2, tray: true, atlas, text: fake_source(), layout })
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
  const early = bar_draws({ width: 960, height: 24, model, palette, scale: 2, tray: true, atlas, text: source, layout, time: 0, marquee })
  assert.ok(early.glyphs.some((glyph) => glyph.color === full), 'the marquee starts at full neon')
  const early_title = early.glyphs.filter((glyph) => glyph.x >= layout.title_left)
  assert.ok(!early_title.some((glyph) => glyph.color === pack(palette.dim)), 'the marquee replaces the normal title')
  const elapsed = (layout.title_right - MARQUEE_FADE - layout.title_left) / (MARQUEE_SPEED * 2)
  const late = bar_draws({
    width: 960, height: 24, model, palette, scale: 2, tray: true, atlas, text: source, layout, time: elapsed, marquee,
  })
  const marquee_glyphs = late.glyphs.filter((glyph) => glyph.x >= layout.title_left)
  assert.ok(marquee_glyphs.length > 0, 'the marquee is still on the strip mid-scroll')
  assert.ok(marquee_glyphs.every((glyph) => glyph.color !== full), 'the last 48 px dim the ink')
  assert.ok(marquee_glyphs.some((glyph) => glyph.color !== pack(palette.panel)), 'the faded ink is still visible')
  const after = bar_draws({
    width: 960, height: 24, model, palette, scale: 2, tray: true, atlas, text: source, layout, time: 99, marquee,
  })
  assert.ok(after.glyphs.some((glyph) => glyph.color === pack(palette.dim)), 'the window title returns after the marquee exits')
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
