import { assert, test } from 'test:runner'
import { create_bar } from '../src/bar/index.js'
import { bar_model, normalize_icon } from '../src/bar/model.js'
import { bar_draws, bar_layout } from '../src/bar/paint.js'
import { DEFAULT_THEME, palette_of } from '../src/bar/theme.js'
import { create_atlas } from '../src/bar/atlas.js'
import { bitmap_source } from '../src/bar/bitmap.js'
import { tooltip_box } from '../src/bar/tooltip.js'
import { create_tooltip_window } from '../src/bar/tooltip-window.js'
import { u16_at, u32_at } from 'rt:x11/wire.js'

const no_sensors = async () => ({ user: 'u', host: 'h', cpu: 0, cores: [0], memory: 0, net: 0 })

test('normalize_icon keeps tooltip text and attention/overlay descriptors', () => {
  const overlay = { width: 1, height: 1, rgba: Uint8Array.from([1, 2, 3, 255]) }
  const icon = normalize_icon({
    key: 'a',
    icon: null,
    glyph: 'x',
    tone: 'warn',
    tooltip: { title: 'Clipboard', description: '2 items' },
    attention: overlay,
    overlay,
  })
  assert.equal(icon.tooltip, 'Clipboard · 2 items')
  assert.equal(icon.attention, overlay)
  assert.equal(icon.overlay, overlay)
  assert.equal(normalize_icon({ key: 'b', tooltip: 'Tip' }).tooltip, 'Tip')
})

const has_text = (pixels) => {
  const first = pixels.subarray(0, 3).join(',')
  for (let at = 0; at < pixels.length; at += 4) {
    if (pixels.subarray(at, at + 3).join(',') !== first) return true
  }
  return false
}
test('hovering an SNI icon builds a below-bar tooltip and leaving clears it', async () => {
  const frames = []
  const surface = {
    backend: 'test',
    render: (params) => {
      frames.push(params)
      return true
    },
  }
  const bar = await create_bar({
    width: 800,
    height: 24,
    surface,
    sensors: { read: no_sensors },
    clock: () => 1000,
  })
  bar.set_icons([{
    key: 'org.example.Item:/StatusNotifierItem',
    icon: null,
    glyph: 'x',
    tone: 'warn',
    tooltip: { title: 'Clipboard', description: '2 items' },
  }])
  await bar.update()
  const slot = bar.layout().sni.slots[0]
  assert.ok(slot !== undefined)
  bar.hover(slot.x + 1, 5)
  assert.equal(bar.model.hover_icon, 'org.example.Item:/StatusNotifierItem')
  await bar.frame(1)
  const scene = bar.tooltip()
  assert.ok(scene !== null)
  assert.equal(scene.text, 'Clipboard · 2 items')
  assert.ok(scene.box.y >= 24, 'the tooltip sits below the bar strip')
  assert.ok(scene.box.x >= 0 && scene.box.x + scene.box.width <= 800, 'the tooltip stays inside the strip')
  assert.ok(scene.glyphs.length > 0, 'the tooltip carries glyph geometry')
  assert.equal(scene.pixels.length, scene.box.width * scene.box.height * 4)
  assert.ok(has_text(scene.pixels), 'the tooltip frame contains drawn text on its fill')
  const draws = frames[frames.length - 1].draws
  assert.equal(draws.overlay_rects.length, 0, 'the bar strip draws no tooltip over itself')
  assert.equal(draws.overlay_glyphs.length, 0)
  bar.hover(-1, -1)
  assert.equal(bar.model.hover_icon, '')
  assert.equal(bar.tooltip(), null, 'leaving the icon clears the tooltip')
})
await test('tooltip boxes sit under a top bar, above a bottom bar and clamp horizontally', () => {
  const atlas = create_atlas(bitmap_source(2))
  const layout = bar_layout({
    width: 320,
    height: 24,
    model: bar_model({ sensors: {} }),
    scale: 2,
    tray: true,
  })
  const slot = { x: 310, width: 10 }
  const top = tooltip_box(atlas, layout, slot, 'Clipboard', 320, 24, 'top')
  assert.ok(top.y >= 24, 'top tooltips render below the strip')
  assert.equal(top.x, 320 - top.width, 'a tooltip near the right edge clamps into the strip')
  assert.ok(top.x >= 0)
  const bottom = tooltip_box(atlas, layout, slot, 'Clipboard', 320, 24, 'bottom')
  assert.ok(bottom.y + bottom.height <= 0, 'bottom tooltips render above the strip')
  assert.equal(bottom.height, top.height)
})
await test('hovering a sensor gauge places its tooltip under the bar', async () => {
  const bar = await create_bar({
    width: 960,
    height: 24,
    surface: { backend: 'test', render: () => true },
    sensors: { read: async () => ({ user: 'u', host: 'h', cpu: 0.3, memory: 0.4, net: 0.1, temperature: 40 }) },
    clock: () => 1000,
  })
  await bar.update()
  const gauge = bar.layout().gauge_slots[2]
  assert.equal(gauge.label, 'T')
  bar.hover(gauge.x, gauge.y)
  const scene = bar.tooltip()
  assert.ok(scene !== null)
  assert.equal(scene.text, 'Temperature 40 C')
  assert.ok(scene.box.y >= 24, 'the gauge tooltip sits below the bar strip')
  assert.ok(scene.box.x >= 0 && scene.box.x + scene.box.width <= 960)
  assert.ok(has_text(scene.pixels))
  bar.hover(-1, -1)
  assert.equal(bar.tooltip(), null)
})
const packets_of = (bytes) => {
  const list = []
  for (let at = 0; at < bytes.length;) {
    const length = u16_at(bytes, at + 2) * 4
    list.push(bytes.subarray(at, at + length))
    at += length
  }
  return list
}
await test('the tooltip window is override-redirect, input-empty and maps below the bar', async () => {
  const packets = []
  const connection = {
    max_request: 65535,
    send: async (bytes) => {
      packets.push(bytes.slice())
      return true
    },
    roundtrip: async () => {
      const reply = new Uint8Array(32)
      reply[0] = 1
      reply[8] = 1
      reply[9] = 135
      return reply
    },
  }
  const tooltip = await create_tooltip_window({ connection, id_base: 0x200000, root: 0x100, depth: 24 })
  assert.ok(!(tooltip instanceof Error))
  assert.equal(tooltip.window, (0x200000 | 2) >>> 0)
  const created = packets[0], created_requests = packets_of(created)
  assert.equal(created[0], 1, 'the first request creates the popup window')
  const background = created_requests[1]
  assert.equal(background[0], 2, 'the tooltip clears its server background')
  assert.equal(u32_at(background, 4), tooltip.window, 'the background change names the tooltip window')
  assert.equal(u32_at(background, 8), 1, 'CWBackPixmap')
  assert.equal(u32_at(background, 12), 0, 'background pixmap None')
  let shape_at = -1
  for (let at = 0; at + 3 < created.length; at++) {
    if (created[at] === 135 && created[at + 1] === 1 && created[at + 2] === 4 && created[at + 3] === 0) {
      shape_at = at
      break
    }
  }
  assert.ok(shape_at >= 0, 'the SHAPE input region is cleared to an empty set')
  assert.equal(created[shape_at + 4], 0, 'shape op is Set')
  assert.equal(created[shape_at + 5], 2, 'shape kind is Input')
  const pixels = new Uint8Array(4 * 2 * 4).fill(0x7f)
  packets.length = 0
  assert.equal(await tooltip.show({ x: 10, y: 28, width: 4, height: 2, pixels, key: 'tip' }), true)
  assert.deepEqual(packets.map((packet) => packet[0]), [12, 72, 8, 12], 'configure, paint, map, then raise')
  packets.length = 0
  assert.equal(await tooltip.show({ x: 10, y: 28, width: 4, height: 2, pixels, key: 'tip' }), true)
  assert.equal(packets.length, 0, 'an unchanged tooltip sends no requests')
  assert.equal(await tooltip.show({ x: 12, y: 28, width: 4, height: 2, pixels, key: 'tip' }), true)
  assert.deepEqual(packets.map((packet) => packet[0]), [12], 'moving repaints no pixels')
  packets.length = 0
  assert.equal(await tooltip.hide(), true)
  assert.deepEqual(packets.map((packet) => packet[0]), [10], 'hiding unmaps the popup')
})

test('an icon-less entry with only an overlay still draws the overlay pixels', () => {
  const overlay = { width: 1, height: 1, rgba: Uint8Array.from([255, 0, 0, 255]) }
  const model = bar_model({
    sensors: {},
    now: new Date(2026, 0, 2),
    icons: [{ key: 'a', icon: null, glyph: 'x', tone: 'text', overlay }],
  })
  assert.equal(model.icons[0].overlay, overlay)
  const atlas = create_atlas(bitmap_source(1))
  const palette = palette_of(DEFAULT_THEME)
  const layout = bar_layout({ width: 480, height: 24, model, scale: 1, tray: true })
  const draws = bar_draws({ width: 480, height: 24, model, palette, scale: 1, tray: true, atlas, layout })
  assert.equal(draws.icons.length, 1)
  assert.equal(draws.icons[0].rgba, overlay.rgba)
})
