// bar — the pure half of the status strip: sensors, the model, the shaderbar
// port (load history + arcs) in the overlay, config, i3 IPC and the X11 request
// bytes. The live surface is exercised by the session tests.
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
import { focused_title, i3_frame, window_event_state, workspace_of } from '../src/bar/i3.js'
import { DEFAULT_CONFIG, normalize_config, parse_config, sample_config } from '../src/bar/config.js'
import { u32_at } from 'rt:x11/wire.js'
import { fake_source, files, registry_of, test_surface, tray_bar } from './bar-helpers.js'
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

  const cores = core_samples(
    'cpu  100 0 100 800 0 0 0 0 0 0\ncpu0 50 0 50 400 0 0 0 0 0 0\ncpu1 50 0 50 400 0 0 0 0 0 0\n',
  )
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
await test('create_sensors caches identity, battery and thermal between 250 ms samples', async () => {
  const table = files({
    '/proc/stat': 'cpu  100 0 100 800 0 0 0 0 0 0\n',
    '/proc/meminfo': 'MemTotal: 1000 kB\nMemAvailable: 250 kB\n',
    '/proc/net/dev': 'eth0: 1000 0 0 0 0 0 0 0 500 0 0 0 0 0 0 0\n',
    '/proc/sys/kernel/hostname': 'host1\n',
    '/sys/class/thermal/thermal_zone0/temp': '45000\n',
    '/sys/class/power_supply/BAT0/capacity': '80\n',
    '/sys/class/power_supply/BAT0/status': 'Discharging\n',
  })
  const reads = new Map()
  let at = 1000
  const sensors = create_sensors({
    read_file: (path) => {
      reads.set(path, (reads.get(path) ?? 0) + 1)
      return table.read(path)
    },
    read_dir: async () => [{ name: 'BAT0' }],
    env_of: () => 'user1',
    clock: () => at,
  })
  const first = await sensors.read()
  const seen = new Map(reads)
  at += 250
  const second = await sensors.read()
  assert.equal(reads.get('/proc/stat'), seen.get('/proc/stat') + 1, 'the CPU counters stay live')
  assert.equal(reads.get('/sys/class/thermal/thermal_zone0/temp'), seen.get('/sys/class/thermal/thermal_zone0/temp'))
  assert.equal(reads.get('/sys/class/power_supply/BAT0/capacity'), seen.get('/sys/class/power_supply/BAT0/capacity'))
  assert.equal(reads.get('/proc/sys/kernel/hostname'), seen.get('/proc/sys/kernel/hostname'))
  assert.equal(second.temperature, first.temperature)
  assert.deepEqual(second.battery, first.battery)
  at += 750
  await sensors.read()
  assert.equal(
    reads.get('/sys/class/thermal/thermal_zone0/temp'),
    seen.get('/sys/class/thermal/thermal_zone0/temp') + 1,
  )
})

await test('the model carries identity, gauges, series and clock', () => {
  const now = new Date(2026, 5, 7, 8, 9, 10)
  const model = bar_model({
    now,
    title: 'xterm',
    sensors: {
      user: 'user1',
      host: 'host1',
      cpu: 0.2,
      cores: [0.1, 0.3],
      memory: 0.7,
      net: 0.1,
      temperature: 40,
      battery: { level: 0.5 },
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
    sensors: {
      user: 'a',
      host: 'b',
      cpu: 0.5,
      cores: [0.5],
      memory: 0.5,
      net: 0.5,
      temperature: 40,
      battery: { level: 0.4 },
    },
    title: 'hello',
  })
  const atlas = create_atlas(bitmap_source(2))
  const draws = bar_draws({ width: 480, height: 24, model, palette, scale: 2, atlas })
  assert.ok(draws.glyphs.length > 0, 'text is a list of glyph instances')
  assert.ok(draws.glyphs.every((glyph) => glyph.width <= 16 && glyph.height <= 16))
  assert.ok(draws.glyphs.some((glyph) => glyph.color === pack(palette.accent)), 'the identity keeps its tone')
  assert.equal(draws.icons.length, 0)
  assert.equal(text_width('abc', 2), 54)
  assert.equal(gauge_zone(5, 24), 120)
  assert.equal(gauge_pitch(24), 24)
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
    label: 'dev',
    focused: true,
    urgent: false,
  })
  assert.deepEqual(workspace_of({ num: 3 }), { label: '3', focused: false, urgent: false })
})
await test('the focused tree leaf supplies the window title', () => {
  const tree = {
    nodes: [{ nodes: [{ name: 'root', window: 1, focused: false }, { name: 'xterm', window: 2, focused: true }] }],
  }
  assert.equal(focused_title(tree), 'xterm')
  assert.equal(focused_title({ nodes: [{ name: 'no-window', focused: true }] }), '')
})
await test('a closed or unfocused window never becomes the title', () => {
  assert.deepEqual(
    window_event_state({ change: 'close', container: { focused: true, window: 2, name: 'xterm' } }, 'xterm'),
    { title: 'xterm', changed: false, refresh: true },
    'close asks i3 for the authoritative tree, including when no window is left',
  )
  assert.deepEqual(
    window_event_state({ change: 'focus', container: { focused: true, window: 3, name: 'Ghostty' } }, 'xterm'),
    { title: 'Ghostty', changed: true, refresh: false },
    'a focused window updates the title immediately',
  )
  assert.deepEqual(
    window_event_state({ change: 'focus', container: { focused: true, name: '1' } }, 'Ghostty'),
    { title: '', changed: true, refresh: false },
    'a focused workspace container clears the title',
  )
  assert.deepEqual(
    window_event_state({ change: 'title', container: { focused: false, window: 3, name: 'other' } }, 'Ghostty'),
    { title: 'Ghostty', changed: false, refresh: false },
    'an unfocused window event leaves the title alone',
  )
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
await test('the strip reads left to right and right-aligns the providers', async () => {
  const bar = await tray_bar()
  await bar.update()
  const layout = bar.layout()
  assert.deepEqual(layout.slots.map((slot) => slot.id), ['bt', 'net'], 'the documented audio, bt, net order wins')
  const last = layout.slots[layout.slots.length - 1]
  assert.equal(last.x + last.width, layout.right_limit, 'providers own the right edge')
  assert.ok(layout.sni.x + layout.sni.width <= layout.dock.x, 'SNI icons sit left of the dock')
  assert.ok(layout.dock.x + layout.dock.width <= layout.slots[0].x, 'the dock sits left of the provider strip')
  assert.ok(layout.title_right <= layout.history_x, 'the title centered span stops before monitoring')
  assert.ok(layout.clock_x >= layout.history_x + layout.history_width, 'the clock has its own slot after the graph')
  assert.ok(
    layout.clock_x + layout.clock_width <= layout.gauge_left,
    'the clock ends before the gauge band',
  )
  assert.equal(layout.dock.width, 96)
})
await test('an empty dock collapses and an occupied dock sizes to its icons', async () => {
  const bar = await tray_bar()
  await bar.update()
  const full = bar.layout()
  bar.set_dock_count(0)
  const empty = bar.layout()
  assert.equal(empty.dock.width, 0, 'no dock icons leaves no dead band')
  assert.equal(empty.dock.x, empty.slots[0].x)
  assert.equal(empty.gauge_right, empty.providers_left - empty.cluster_gap)
  assert.ok(empty.gauge_right > full.gauge_right, 'gauges move right with the free width')
  bar.set_dock_count(1)
  const one = bar.layout()
  assert.equal(one.dock.width, 24)
  assert.ok(one.dock.x + one.dock.width + one.cluster_gap <= one.slots[0].x)
  assert.ok(one.gauge_right <= one.dock.x - one.cluster_gap)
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
  const order = ['audio', 'bt', 'net', 'energy']
  assert.deepEqual(
    bar.model.elements.map((element) => element.id),
    [...order, 'account'],
    'the model reads in the documented order',
  )
  const layout = bar.layout()
  assert.deepEqual(
    layout.slots.map((slot) => slot.id),
    ['account', ...order],
    'the session icon moves to the left cluster while providers keep their order',
  )
  const last = layout.slots[layout.slots.length - 1]
  assert.equal(last.x + last.width, layout.right_limit, 'the provider strip stays right-aligned')
  const account = layout.slots[0]
  assert.equal(account.x, layout.pad, 'the session icon starts at the left padding')
  assert.ok(account.x + account.width <= layout.identity_x, 'the session icon precedes the identity')
  const right = layout.slots.slice(1)
  for (let index = 1; index < right.length; index++) {
    assert.ok(right[index - 1].x < right[index].x, `${order[index]} follows ${order[index - 1]}`)
  }
})
await test('a sensor frame carries live graph rows spread over the strip', async () => {
  let captured = null
  const surface = {
    backend: 'test',
    render: (model) => {
      captured = model
      return true
    },
  }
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
