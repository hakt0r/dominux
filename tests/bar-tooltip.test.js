import { assert, test } from 'test:runner'
import { create_bar } from '../src/bar/index.js'
import { bar_model, normalize_icon } from '../src/bar/model.js'
import { bar_draws, bar_layout } from '../src/bar/paint.js'
import { DEFAULT_THEME, palette_of } from '../src/bar/theme.js'
import { create_atlas } from '../src/bar/atlas.js'
import { bitmap_source } from '../src/bar/bitmap.js'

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

test('hovering an SNI icon paints its tooltip overlay and leaving clears it', async () => {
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
  const draws = frames[frames.length - 1].draws
  assert.equal(draws.overlay_rects.length, 1)
  assert.ok(draws.overlay_glyphs.length > 0)
  bar.hover(-1, -1)
  assert.equal(bar.model.hover_icon, '')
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
