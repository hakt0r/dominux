// bar — the pure half of the status strip: formatting, the /proc parsers, the
// model, the raster and the X11 request bytes. The surface that talks to a
// live display is exercised by the session tests, not here.

import { test, assert } from 'test:runner'
import { bytes_text, day_text, clock_text, percent_text, rate_text } from '../src/bar/format.js'
import {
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
import { i3_frame, workspace_of, focused_title } from '../src/bar/i3.js'
import { DEFAULT_CONFIG, normalize_config, parse_config, sample_config } from '../src/bar/config.js'
import { gauge_width, paint_frame, paint_overlay, text_width } from '../src/bar/paint.js'
import { create_engine } from '../src/bar/engine.js'
import { create_bar } from '../src/bar/index.js'
import { DEFAULT_THEME, palette_of, rgb } from '../src/bar/theme.js'
import {
  concat,
  change_property_u32,
  intern_atom,
  pad4,
  parse_setup,
  put_image,
  setup_request,
  u16_at,
  u32_at,
} from '../src/bar/x11/wire.js'

const files = (entries) => {
  const table = new Map(Object.entries(entries))
  return {
    read: async (path) => (table.has(path) ? table.get(path) : ''),
    set: (path, value) => table.set(path, value),
  }
}

const setup_reply = ({ width = 1280, height = 800, depth = 24, vendor = 'dominux', formats = 1 } = {}) => {
  const name = new TextEncoder().encode(vendor)
  const screen = 40 + name.length + pad4(name.length) + formats * 8
  const bytes = new Uint8Array(screen + 40)
  const view = new DataView(bytes.buffer)
  bytes[0] = 1
  view.setUint16(2, 11, true)
  view.setUint32(12, 0x400000, true)
  view.setUint32(16, 0x1fffff, true)
  view.setUint16(24, name.length, true)
  view.setUint16(26, 65535, true)
  bytes[28] = 1
  bytes[29] = formats
  bytes.set(name, 40)
  view.setUint32(screen, 0x7b, true)
  view.setUint16(screen + 20, width, true)
  view.setUint16(screen + 22, height, true)
  bytes[screen + 38] = depth
  return bytes
}

await test('format prints bytes, rates, percentages and the clock', () => {
  assert.equal(bytes_text(0), '0B')
  assert.equal(bytes_text(1023), '1023B')
  assert.equal(bytes_text(1536), '1.5K')
  assert.equal(bytes_text(20 * 1024 * 1024), '20M')
  assert.equal(rate_text(2048), '2.0K/s')
  assert.equal(percent_text(0.456), '46%')
  assert.equal(percent_text(2), '100%')
  const date = new Date(2026, 0, 2, 3, 4, 5)
  assert.equal(clock_text(date), '03:04:05')
  assert.equal(day_text(date), '2026/01/02')
})

await test('the /proc parsers read a cpu, memory and network sample', () => {
  const first = cpu_sample('cpu  100 0 100 800 0 0 0 0 0 0\n')
  assert.deepEqual(first, { total: 1000, idle: 800 })
  const second = { total: 1800, idle: 1400 }
  assert.equal(cpu_usage(second, first), 0.25)
  assert.equal(cpu_usage(first, null), 0)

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
    '/proc/stat': 'cpu  100 0 100 800 0 0 0 0 0 0\n',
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
  assert.equal(first.memory, 0.75)
  assert.equal(first.rx, 0)
  assert.equal(first.temperature, 45)
  assert.deepEqual(first.battery, { level: 0.8, charging: false })

  table.set('/proc/stat', 'cpu  200 0 200 1400 0 0 0 0 0 0\n')
  table.set('/proc/net/dev', 'eth0: 3000 0 0 0 0 0 0 0 1000 0 0 0 0 0 0 0\n')
  at += 1000
  const second = await sensors.read()
  assert.equal(second.cpu, 0.25)
  assert.equal(second.rx, 2000)
  assert.equal(second.tx, 500)
  assert.equal(second.net, 0.0025)
})

await test('the model carries the identity, gauges and clock', () => {
  const now = new Date(2026, 5, 7, 8, 9, 10)
  const model = bar_model({
    now,
    title: 'xterm',
    sensors: { user: 'user1', host: 'host1', cpu: 0.2, memory: 0.7, net: 0.1, temperature: 40, battery: { level: 0.5 } },
  })
  assert.deepEqual(model.left.map((part) => part.text), ['user1', '@', 'host1'])
  assert.equal(model.title, 'xterm')
  assert.equal(model.clock, '08:09:10')
  assert.equal(model.day, '2026/06/07')
  assert.deepEqual(model.gauges.map((gauge) => gauge.label), ['C', 'M', 'N', 'B', 'T'])
  const palette = palette_of(DEFAULT_THEME)
  assert.deepEqual(model.gauges[0].color, palette.good)
  assert.deepEqual(bar_model({ sensors: { cpu: 0.9 } }).gauges[0].color, palette.bad)
  assert.deepEqual(bar_model({ sensors: { cpu: 0.7 } }).gauges[0].color, palette.warn)
})

await test('the raster fills every pixel and keeps the accent edge', () => {
  const palette = palette_of(DEFAULT_THEME)
  const model = bar_model({ sensors: { user: 'a', host: 'b', cpu: 0.5, memory: 0.5, net: 0.5 }, title: 'hello' })
  const width = 200
  const height = 24
  const frame = new Uint8Array(width * height * 4)
  paint_frame(frame, width, height, model, 1.5, palette, 2)
  assert.equal(frame.length, width * height * 4)
  for (let index = 3; index < frame.length; index += 4) assert.equal(frame[index], 0xff)
  const row = height - 1
  const last = (row * width + 0) * 4
  assert.ok(frame[last + 1] > 80, 'the bottom edge carries the accent')
  const top = 0
  assert.ok(frame[top] + frame[top + 1] + frame[top + 2] > 0, 'the shader paints the background')
  assert.equal(text_width('abc', 2), 54)
  assert.equal(gauge_width({ label: 'C' }, 2), text_width('C', 2) + 16)
})

await test('the bar config clamps values and layers the CLI over the file', () => {
  const config = normalize_config(
    { height: 999, fps: 0, position: 'bottom', theme: { accent: '#00ff00', bogus: '#ffffff' } },
    { height: 32 },
  )
  assert.equal(config.height, 32, 'the CLI wins over the file')
  assert.equal(config.fps, 1)
  assert.equal(config.position, 'bottom')
  assert.deepEqual(config.theme, { accent: '#00ff00' })
  assert.equal(normalize_config({ position: 'left' }).position, 'top')
  assert.equal(normalize_config({ scale: -2 }).scale, 1)
  assert.equal(normalize_config({}).scale, null)
  assert.equal(normalize_config({}).software, false)
  assert.equal(normalize_config({ software: true }).software, true)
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

await test('a broken bar config is an error value, not a throw', () => {
  assert.ok(parse_config('{') instanceof Error)
  assert.ok(parse_config('[]') instanceof Error)
  assert.deepEqual(parse_config('{"height":30}'), { height: 30 })
  assert.deepEqual(JSON.parse(sample_config()), JSON.parse(JSON.stringify(DEFAULT_CONFIG)))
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
  const blank = new Uint8Array(width * height * 4)
  paint_overlay(blank, width, height, { left: [], title: '', gauges: [], workspaces: model.workspaces, clock: '', day: '' }, palette, 2)
  let painted = 0
  for (let offset = 0; offset < width * height * 4; offset += 4) {
    if (blank[offset] + blank[offset + 1] + blank[offset + 2] > 0) painted += 1
  }
  assert.ok(painted > 0, 'workspace labels are painted')
})

await test('the engine resizes and create_bar keeps the status', async () => {
  const engine = create_engine({ width: 64, height: 16 })
  assert.equal(engine.width, 64)
  assert.deepEqual(engine.render({ left: [], gauges: [], title: '' }, 0).length, 64 * 16 * 4)
  engine.resize(32, 8)
  assert.equal(engine.width, 32)
  assert.equal(engine.render({ left: [], gauges: [], title: '' }, 0).length, 32 * 8 * 4)

  const bar = await create_bar({
    width: 120,
    height: 24,
    shader: false,
    clock: () => Date.UTC(2026, 0, 1),
    sensors: { read: async () => ({ user: 'user1', host: 'host1', cpu: 0.3, memory: 0.4, net: 0.1 }) },
  })
  const model = await bar.update()
  assert.equal(model.left[0].text, 'user1')
  assert.equal(bar.backend, 'software')
  bar.set_status({ title: 'xterm', workspaces: [{ label: '2', focused: true }] })
  const withStatus = await bar.update()
  assert.equal(withStatus.title, 'xterm')
  assert.deepEqual(withStatus.workspaces.map((workspace) => workspace.label), ['2'])
  const pixels = await bar.frame(3)
  assert.equal(pixels.length, 120 * 24 * 4)
})

await test('the X11 setup request and reply parse exactly', () => {
  const setup = setup_request()
  assert.equal(setup.length, 12)
  assert.equal(setup[0], 0x6c)
  assert.equal(u16_at(setup, 2), 11)

  const parsed = parse_setup(setup_reply())
  assert.equal(parsed.id_base, 0x400000)
  assert.equal(parsed.id_mask, 0x1fffff)
  assert.equal(parsed.max_request, 65535)
  assert.equal(parsed.root, 0x7b)
  assert.equal(parsed.width, 1280)
  assert.equal(parsed.height, 800)
  assert.equal(parsed.depth, 24)
})

await test('the request builders put the fields on the wire', () => {
  const image = put_image({ drawable: 0x42, gc: 0x43, width: 4, height: 2, dst_y: 7, depth: 24, bytes: new Uint8Array(32) })
  assert.equal(image[0], 72)
  assert.equal(image[1], 2)
  assert.equal(u16_at(image, 2), image.length / 4)
  assert.equal(u32_at(image, 4), 0x42)
  assert.equal(u32_at(image, 8), 0x43)
  assert.equal(u16_at(image, 12), 4)
  assert.equal(u16_at(image, 14), 2)
  assert.equal(image[21], 24)

  const property = change_property_u32(0x42, 0x10, 0x11, [0, 5, 9])
  assert.equal(property[0], 18)
  assert.equal(u32_at(property, 4), 0x42)
  assert.equal(u32_at(property, 8), 0x10)
  assert.equal(u32_at(property, 12), 0x11)
  assert.equal(property[16], 32)
  assert.equal(u32_at(property, 20), 3)
  assert.equal(u32_at(property, 24), 0)
  assert.equal(u32_at(property, 32), 9)

  const atom = intern_atom('MIT-SHM')
  assert.equal(atom[0], 16)
  assert.equal(u16_at(atom, 4), 7)
  assert.equal(new TextDecoder().decode(atom.subarray(8, 15)), 'MIT-SHM')
  assert.equal(pad4(7), 1)
  assert.equal(concat([new Uint8Array([1]), new Uint8Array([2])]).length, 2)
  assert.deepEqual(rgb('#22d3ee'), [0x22, 0xd3, 0xee])
})
