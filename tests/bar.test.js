// bar — the pure half of the status strip: sensors, the model, the shaderbar
// port (load history + arcs) in the software raster, config, i3 IPC and the X11
// request bytes. The live surface is exercised by the session tests.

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
import { create_history } from '../src/bar/history.js'
import { gauge_pitch, gauge_zone } from '../src/bar/geometry.js'
import { bar_layout, draw_text, paint_frame, paint_overlay, text_width } from '../src/bar/paint.js'
import { create_engine } from '../src/bar/engine.js'
import { create_bar } from '../src/bar/index.js'
import { DEFAULT_THEME, mix, palette_of, rgb } from '../src/bar/theme.js'
import { write_params } from '../src/bar/gpu.js'
import { i3_frame, workspace_of, focused_title } from '../src/bar/i3.js'
import { DEFAULT_CONFIG, normalize_config, parse_config, sample_config } from '../src/bar/config.js'
import {
  concat,
  change_property_u32,
  client_message,
  configure_window,
  EVENT_MASK,
  get_property,
  get_selection_owner,
  intern_atom,
  pad4,
  parse_event,
  parse_property,
  parse_setup,
  put_image,
  reparent_window,
  selection_owner,
  send_event,
  select_input,
  set_selection_owner,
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
  assert.deepEqual(model.gauges.map((gauge) => gauge.label), ['C', 'M', 'N', 'B', 'T'])
  assert.deepEqual(model.series.slice(0, 2), [0.1, 0.3], 'one row per core')
  const palette = palette_of(DEFAULT_THEME)
  assert.deepEqual(model.gauges[0].color, palette.good)
  assert.deepEqual(bar_model({ sensors: { cpu: 0.9 } }).gauges[0].color, palette.bad)
  assert.deepEqual(bar_model({ sensors: { cpu: 0.7 } }).gauges[0].color, palette.warn)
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

await test('the software raster draws the panel, load graph, arcs and text', () => {
  const palette = palette_of(DEFAULT_THEME)
  const model = bar_model({
    sensors: { user: 'a', host: 'b', cpu: 0.5, cores: [0.5], memory: 0.5, net: 0.5, temperature: 40, battery: { level: 0.4 } },
    title: 'hello',
  })
  const width = 200
  const height = 24
  const frame = new Uint8Array(width * height * 4)
  const history = create_history({ rows: 2, columns: 8 })
  history.push([1, 0.5])
  history.push([0.25, 0.75])
  paint_frame(frame, width, height, model, palette, 2, history)
  for (let index = 3; index < frame.length; index += 4) assert.equal(frame[index], 0xff)
  const colours = new Set()
  for (let index = 0; index < frame.length; index += 4) {
    colours.add(frame[index] | (frame[index + 1] << 8) | (frame[index + 2] << 16))
  }
  assert.ok(colours.size > 3, 'panel, white current bar, history tint, text')
  assert.equal(text_width('abc', 2), 54)
  assert.equal(gauge_zone(5, 24), 84)
  assert.equal(gauge_pitch(24), 28)
})

await test('bitmap glyphs are not mirrored', () => {
  const frame = new Uint8Array(16 * 16 * 4)
  draw_text(frame, 16, 16, 'l', 0, 0, 1, [255, 255, 255])
  let left = 0
  let right = 0
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 8; x++) {
      if (frame[(y * 16 + x) * 4 + 3] === 0) continue
      if (x < 4) left += 1
      else right += 1
    }
  }
  assert.ok(left > right, 'the stem of l sits on the left, so the bit order is LSB-first')
})

await test('the overlay leaves the gauge zone to the shader', () => {
  const palette = palette_of(DEFAULT_THEME)
  const model = bar_model({
    now: new Date(2026, 0, 2, 3, 4, 5),
    sensors: { user: 'user1', host: 'host1', cpu: 0.3, memory: 0.4, net: 0.1, battery: { level: 0.5 }, temperature: 40 },
  })
  const width = 480
  const height = 24
  const blank = new Uint8Array(width * height * 4)
  const layout = bar_layout({ width, height, model, scale: 2, tray: true })
  paint_overlay(blank, width, height, model, palette, 2, { tray: true })
  const zone = gauge_zone(model.gauges.length, height)
  let touched_gauge = false
  let touched_left = false
  for (let offset = 0; offset < blank.length; offset += 4) {
    const painted = blank[offset] + blank[offset + 1] + blank[offset + 2] > 0
    if (!painted) continue
    const x = (offset / 4) % width
    if (x >= layout.gauge_right - zone && x < layout.gauge_right) touched_gauge = true
    else if (x < layout.gauge_right - zone) touched_left = true
  }
  assert.equal(touched_gauge, false, 'the bitmap fallback never paints the gauge cells')
  assert.equal(touched_left, true, 'the identity and clock are painted')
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

await test('the engine resizes and create_bar keeps the status', async () => {
  const engine = create_engine({ width: 64, height: 16 })
  assert.equal(engine.width, 64)
  assert.deepEqual(engine.render({ left: [], gauges: [], title: '' }, null).length, 64 * 16 * 4)
  engine.resize(32, 8)
  assert.equal(engine.width, 32)
  assert.equal(engine.render({ left: [], gauges: [], title: '' }, null).length, 32 * 8 * 4)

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

await test('the tray and event request builders put the fields on the wire', () => {
  const attributes = select_input(0x42, EVENT_MASK.BUTTON_PRESS | EVENT_MASK.EXPOSURE)
  assert.equal(attributes[0], 2)
  assert.equal(u32_at(attributes, 4), 0x42)
  assert.equal(u32_at(attributes, 8), 0x0800)
  assert.equal(u32_at(attributes, 12), (1 << 2) | (1 << 15))
  assert.equal(attributes.length, 16)

  const reparent = reparent_window(0x10, 0x20, 3, 4)
  assert.equal(reparent[0], 7)
  assert.equal(u32_at(reparent, 4), 0x10)
  assert.equal(u32_at(reparent, 8), 0x20)
  assert.equal(u16_at(reparent, 12), 3)
  assert.equal(u16_at(reparent, 14), 4)

  const configure = configure_window(0x42, { x: 5, y: 6, width: 100, height: 24, border_width: 0 })
  assert.equal(configure[0], 12)
  assert.equal(u32_at(configure, 4), 0x42)
  assert.equal(u16_at(configure, 8), 31)
  assert.equal(u16_at(configure, 12), 5)
  assert.equal(u16_at(configure, 14), 6)
  assert.equal(u32_at(configure, 16), 100)
  assert.equal(u32_at(configure, 20), 24)
  assert.equal(u32_at(configure, 24), 0)
  assert.equal(configure.length, 28)

  const owner = set_selection_owner({ window: 0x42, selection: 0x99 })
  assert.equal(owner[0], 22)
  assert.equal(u32_at(owner, 4), 0x42)
  assert.equal(u32_at(owner, 8), 0x99)
  assert.equal(u32_at(owner, 12), 0)

  const query = get_selection_owner(0x99)
  assert.equal(query[0], 23)
  assert.equal(u32_at(query, 4), 0x99)

  const property = get_property({ window: 0x42, property: 0x99, type: 0x10, length: 8 })
  assert.equal(property[0], 20)
  assert.equal(property[1], 0)
  assert.equal(u32_at(property, 4), 0x42)
  assert.equal(u32_at(property, 8), 0x99)
  assert.equal(u32_at(property, 12), 0x10)
  assert.equal(u32_at(property, 16), 0)
  assert.equal(u32_at(property, 20), 8)
  assert.equal(get_property({ window: 1, property: 2, delete: true })[1], 1)
})

await test('ClientMessage and SendEvent encode and parse exactly', () => {
  const message = client_message({ window: 0x7b, type: 0x123, data: [1, 2, 3, 4, 5] })
  assert.equal(message.length, 32)
  assert.equal(message[0], 33)
  assert.equal(message[1], 32)
  assert.equal(u32_at(message, 4), 0x7b)
  assert.equal(u32_at(message, 8), 0x123)
  assert.equal(u32_at(message, 12), 1)
  assert.equal(u32_at(message, 28), 5)

  const parsed = parse_event(message)
  assert.equal(parsed.type, 33)
  assert.equal(parsed.window, 0x7b)
  assert.equal(parsed.message_type, 0x123)
  assert.equal(parsed.format, 32)
  assert.deepEqual(parsed.data, [1, 2, 3, 4, 5])

  const sent = send_event({ destination: 0x7b, event_mask: EVENT_MASK.STRUCTURE_NOTIFY, event: message })
  assert.equal(sent[0], 25)
  assert.equal(sent[1], 0)
  assert.equal(sent.length, 44)
  assert.equal(u32_at(sent, 4), 0x7b)
  assert.equal(u32_at(sent, 8), EVENT_MASK.STRUCTURE_NOTIFY)
  assert.equal(sent[12], 33)

  const short = client_message({ window: 1, type: 2, format: 16, data: [7, 8] })
  assert.equal(short[1], 16)
  assert.deepEqual(parse_event(short).data.slice(0, 2), [7, 8])
})

await test('core events parse into their named fields', () => {
  const press = new Uint8Array(32)
  press[0] = 4
  press[1] = 1
  const press_view = new DataView(press.buffer)
  press_view.setUint32(4, 123, true)
  press_view.setUint32(12, 0x200001, true)
  press_view.setInt16(24, 17, true)
  press_view.setInt16(26, 9, true)
  const parsed = parse_event(press)
  assert.equal(parsed.type, 4)
  assert.equal(parsed.detail, 1)
  assert.equal(parsed.time, 123)
  assert.equal(parsed.window, 0x200001)
  assert.equal(parsed.x, 17)
  assert.equal(parsed.y, 9)

  const expose = new Uint8Array(32)
  expose[0] = 12
  new DataView(expose.buffer).setUint32(4, 0x42, true)
  assert.equal(parse_event(expose).window, 0x42)

  const unmap = new Uint8Array(32)
  unmap[0] = 18
  new DataView(unmap.buffer).setUint32(8, 0x55, true)
  assert.equal(parse_event(unmap).window, 0x55)

  const destroy = new Uint8Array(32)
  destroy[0] = 17
  new DataView(destroy.buffer).setUint32(8, 0x56, true)
  assert.equal(parse_event(destroy).window, 0x56)

  const configure = new Uint8Array(32)
  configure[0] = 22
  const configure_view = new DataView(configure.buffer)
  configure_view.setUint32(8, 0x57, true)
  configure_view.setUint16(20, 96, true)
  configure_view.setUint16(22, 24, true)
  assert.equal(parse_event(configure).window, 0x57)
  assert.equal(parse_event(configure).width, 96)
  assert.equal(parse_event(configure).height, 24)
})

await test('selection and property replies parse by offset', () => {
  const owner_reply = new Uint8Array(32)
  owner_reply[0] = 1
  new DataView(owner_reply.buffer).setUint32(8, 0x4242, true)
  assert.equal(selection_owner(owner_reply), 0x4242)

  const reply = new Uint8Array(40)
  reply[0] = 1
  reply[1] = 32
  const view = new DataView(reply.buffer)
  view.setUint32(4, 2, true)
  view.setUint32(8, 0x10, true)
  view.setUint32(16, 2, true)
  view.setUint32(32, 7, true)
  view.setUint32(36, 9, true)
  const property = parse_property(reply)
  assert.equal(property.format, 32)
  assert.equal(property.type, 0x10)
  assert.equal(property.count, 2)
  assert.deepEqual(property.values, [7, 9])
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
    shader: false,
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

await test('the right side puts providers at the edge, then gauges, clock and dock', async () => {
  const bar = await tray_bar()
  await bar.update()
  const layout = bar.layout()
  assert.deepEqual(layout.slots.map((slot) => slot.id), ['net', 'bt'])
  const last = layout.slots[layout.slots.length - 1]
  assert.equal(last.x + last.width, layout.right_limit, 'providers own the right edge')
  assert.ok(layout.gauge_right <= layout.slots[0].x, 'the gauge zone sits left of the providers')
  assert.ok(layout.clock_x + layout.clock_width <= layout.gauge_right, 'the clock sits left of the gauges')
  assert.equal(layout.dock.width, 96)
  assert.ok(layout.dock.x + layout.dock.width <= layout.clock_x, 'the dock sits left of the clock')
  assert.ok(layout.title_right <= layout.dock.x, 'the title never reaches the dock')
})

const fake_painter = () => ({
  line_height: 16,
  width: (text) => String(text).length * 10,
  draw: (frame, width, height, text, x, y, color) => {
    const glyph_width = String(text).length * 10
    for (let column = 0; column < glyph_width; column++) {
      const pixel = x + column
      if (pixel < 0 || pixel >= width) continue
      const at = (y * width + pixel) * 4
      frame[at] = color[2]
      frame[at + 1] = color[1]
      frame[at + 2] = color[0]
      frame[at + 3] = 0xff
    }
    return glyph_width
  },
})

await test('the overlay paints the gauge glyph watermarks inside the gauge cells', () => {
  const palette = palette_of(DEFAULT_THEME)
  const model = bar_model({
    now: new Date(2026, 0, 2, 3, 4, 5),
    sensors: { user: 'user1', host: 'host1', cpu: 0.3, memory: 0.4, net: 0.1, battery: { level: 0.5 }, temperature: 40 },
  })
  const width = 480
  const height = 24
  const painter = fake_painter()
  const frame = new Uint8Array(width * height * 4)
  const layout = bar_layout({ width, height, model, scale: 2, tray: true, text: painter })
  paint_overlay(frame, width, height, model, palette, 2, { tray: true, text: painter })
  const color = mix(palette.panel, palette.text, 0.18)
  const pitch = gauge_pitch(height)
  const glyphs = ['C', 'M', 'N', 'B', 'T']
  const y = Math.floor((height - painter.line_height) / 2)
  glyphs.forEach((glyph, index) => {
    const center = layout.gauge_right - pitch * Math.floor(index / 2) - pitch / 2
    const x = Math.round(center - 5)
    const at = (y * width + x) * 4
    assert.deepEqual([frame[at + 2], frame[at + 1], frame[at]], color, `${glyph} watermark colour`)
    assert.ok(Math.abs(x + 5 - center) <= 1, `${glyph} sits in its gauge cell`)
  })
})

await test('the shader params carry the gauge edge and the bitmap fallback keeps the width', () => {
  const model = bar_model({ sensors: { cpu: 0.3, memory: 0.4, net: 0.1 } })
  const layout = bar_layout({ width: 480, height: 24, model, scale: 2, tray: true })
  const params = new Float32Array(44)
  write_params(params, 480, 24, { ...model, gauge_right: layout.gauge_right })
  assert.equal(params[2], layout.gauge_right, 'size.z is the arc right edge')
  assert.ok(layout.gauge_right < 480)
  write_params(params, 480, 24, model)
  assert.equal(params[2], 480, 'a model without gauge_right falls back to width')
})

await test('an open provider leaves a tab marker under its strip', async () => {
  const bar = await tray_bar()
  await bar.update()
  bar.set_active('bt')
  await bar.update()
  const layout = bar.layout()
  const palette = palette_of(DEFAULT_THEME)
  const frame = new Uint8Array(960 * 24 * 4)
  paint_overlay(frame, 960, 24, bar.model, palette, 1, { tray: true, dock_width: 96 })
  const slot = layout.slots.find((entry) => entry.id === 'bt')
  const at = ((23 * 960) + slot.x + Math.floor(slot.width / 2)) * 4
  assert.deepEqual([frame[at + 2], frame[at + 1], frame[at]], palette.accent)
})

await test('hit-testing maps columns to provider, dock and clock clicks', async () => {
  const clicks = []
  const bar = await tray_bar({ on_element: (id, x, window_y) => clicks.push([id, x, window_y]) })
  await bar.update()
  const layout = bar.layout()
  const provider = layout.slots[0]
  assert.deepEqual(bar.hit_test(provider.x + 1), { kind: 'provider', id: 'net' })
  assert.deepEqual(bar.hit_test(layout.dock.x + 1), { kind: 'dock' })
  assert.deepEqual(bar.hit_test(layout.clock_x + 1), { kind: 'clock' })
  assert.equal(bar.hit_test(1), null)
  assert.deepEqual(bar.click(provider.x + 1, 11), { kind: 'provider', id: 'net' })
  assert.deepEqual(clicks, [['net', provider.x + 1, 11]])
})

await test('a long title is clipped before the provider strip and the clock', () => {
  const palette = palette_of(DEFAULT_THEME)
  const model = {
    left: [], workspaces: [], title: 'W'.repeat(120), gauges: [], clock: '12:00', day: '',
    elements: [{ id: 'net', text: 'net', tone: 'accent', title: 'Network' }],
  }
  const width = 400
  const height = 24
  const frame = new Uint8Array(width * height * 4)
  paint_overlay(frame, width, height, model, palette, 1, { tray: true, dock_width: 48 })
  const layout = bar_layout({ width, height, model, scale: 1, tray: true, dock_width: 48 })
  const dim = palette.dim
  let title_pixels = 0
  let leaked = 0
  for (let offset = 0; offset < frame.length; offset += 4) {
    if (frame[offset] === dim[2] && frame[offset + 1] === dim[1] && frame[offset + 2] === dim[0]) {
      const x = (offset / 4) % width
      title_pixels += 1
      if (x > layout.title_right) leaked += 1
    }
  }
  assert.ok(title_pixels > 0, 'the title is painted where it fits')
  assert.equal(leaked, 0, 'no title glyph crosses into the provider or clock zone')
})
