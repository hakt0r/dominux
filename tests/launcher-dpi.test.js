// launcher dpi — the pure geometry behind the scaled launcher and bar.

import { assert, test } from 'test:runner'
import { create_painter, metrics_of } from '../src/launcher/paint.js'
import { view_height } from '../src/launcher/main.js'
import { normalize_config, scaled_geometry } from '../src/bar/config.js'
import { mix } from '../src/bar/theme.js'
import { PANEL_ALPHA } from '../src/launcher/style.js'

const pane = (overrides = {}) => ({
  role: 'object',
  open: true,
  active: false,
  query: '',
  chosen: '',
  cursor: 0,
  rows: [],
  ...overrides,
})

const row = (label) => ({ label, detail: '', kind: '' })

const three_panes = () => ({
  title: 'dominux',
  subtitle: 'launcher',
  stage: 0,
  panes: [
    pane({ active: true, rows: [row('Terminal'), row('Files')], cursor: 0 }),
    pane({ role: 'action' }),
    pane({ role: 'indirect', open: false }),
  ],
})

const many_rows = (count) => pane({ active: true, rows: Array.from({ length: count }, (_, at) => row(`Row ${at}`)) })

const pixel = (frame, width, x, y) => {
  const at = (y * width + x) * 4
  return [frame[at + 2], frame[at + 1], frame[at]]
}
const alpha_at = (frame, width, x, y) => frame[(y * width + x) * 4 + 3]
const premult = (color, alpha = PANEL_ALPHA) => color.map((component) => Math.round((component * alpha) / 255))

test('metrics at 1x follow the 4/8 spacing grid', () => {
  assert.deepEqual(metrics_of(1000), {
    ratio: 1,
    bitmap_scale: 1,
    width: 760,
    margin: 12,
    radius: 12,
    header: 44,
    field: 58,
    row: 46,
    footer: 34,
    pad: 20,
    gap: 8,
    icon: 28,
    icon_gap: 12,
    caret: 2,
    caret_height: 18,
    face: 26,
    small: 20,
    line: 1,
    min_height: 220,
    max_height: 600,
    text_x: 60,
  })
})

test('metrics at 1.5x round every constant', () => {
  assert.deepEqual(metrics_of(1500), {
    ratio: 1.5,
    bitmap_scale: 2,
    width: 1140,
    margin: 18,
    radius: 18,
    header: 66,
    field: 87,
    row: 69,
    footer: 51,
    pad: 30,
    gap: 12,
    icon: 42,
    icon_gap: 18,
    caret: 3,
    caret_height: 27,
    face: 39,
    small: 30,
    line: 2,
    min_height: 330,
    max_height: 900,
    text_x: 90,
  })
})

test('metrics grow monotonically and stay integers', () => {
  const steps = [750, 1000, 1250, 1500, 2000, 2500, 3000].map((milli) => metrics_of(milli))
  const keys = Object.keys(steps[0]).filter((key) => key !== 'ratio')
  for (const key of keys) {
    for (let at = 1; at < steps.length; at += 1) {
      assert.ok(Number.isInteger(steps[at][key]), `${key} is an integer`)
      assert.ok(steps[at][key] >= steps[at - 1][key], `${key} does not shrink`)
    }
  }
  assert.ok(steps[steps.length - 1].width > steps[0].width)
})

test('view_height covers margin, bands and rows', () => {
  assert.equal(view_height({ panes: [] }), 220)
  assert.equal(view_height({ panes: [many_rows(4)] }), 24 + 44 + 58 + 34 + 4 * 46)
  assert.equal(view_height({ panes: [many_rows(15)] }), 600)
  assert.equal(view_height({ panes: [pane({}), pane({ open: false, active: true, rows: [row('x')] })] }), 220)
})

test('view_height scales and the clamp scales with it', () => {
  assert.equal(view_height({ panes: [many_rows(4)] }, 1500), 36 + 66 + 87 + 51 + 4 * 69)
  assert.equal(view_height({ panes: [many_rows(15)] }, 1500), 900)
  assert.equal(view_height({ panes: [] }, 2000), 440)
})

test('the painter sizes the frame by the scaled window and paints a 3-pane view', () => {
  const metrics = metrics_of(1500)
  const painter = create_painter({ width: 1140, height: 840, milli: 1500, typeface: null })
  const frame = painter.paint(three_panes())
  assert.equal(frame.length, 1140 * 840 * 4)
  assert.deepEqual(pixel(frame, 1140, 100, 0), [0, 0, 0])
  assert.equal(alpha_at(frame, 1140, 100, 0), 0, 'the margin outside the panel is transparent')
  assert.deepEqual(pixel(frame, 1140, metrics.margin, 400), painter.palette.border)
  assert.equal(alpha_at(frame, 1140, metrics.margin, 400), 255, 'the border is opaque')
  assert.deepEqual(pixel(frame, 1140, metrics.margin + metrics.line, 400), premult(painter.palette.panel))
  assert.equal(alpha_at(frame, 1140, metrics.margin + metrics.line, 400), PANEL_ALPHA, 'the panel is 92% opaque')
})

test('a row at 2x lands inside the rounded selection box', () => {
  const width = 1520
  const height = 1120
  const metrics = metrics_of(2000)
  const painter = create_painter({ width, height, milli: 2000, typeface: null })
  const frame = painter.paint({ title: 't', stage: 0, panes: [many_rows(2)] })
  const top = metrics.margin + metrics.header + metrics.field
  const highlight = mix(painter.palette.panel, painter.palette.text, 0.08)
  const x = metrics.margin + metrics.pad - 5
  assert.deepEqual(pixel(frame, width, x, top + 20), highlight)
  assert.deepEqual(pixel(frame, width, x, top - 8), premult(painter.palette.panel))
})

test('the painter fills in omitted panes so the sentence never collapses', () => {
  const width = 760
  const height = 300
  const metrics = metrics_of(1000)
  const painter = create_painter({ width, height, milli: 1000, typeface: null })
  const frame = painter.paint({ title: 't', stage: 0, panes: [many_rows(1)] })
  const inner_x = metrics.margin + metrics.pad, col = Math.round((width - metrics.margin * 2 - metrics.pad * 2) / 3)
  const divider = mix(painter.palette.panel, painter.palette.border, 0.7)
  assert.deepEqual(pixel(frame, width, inner_x + col, metrics.margin + metrics.header + 20), divider)
  assert.deepEqual(pixel(frame, width, inner_x + col * 2, metrics.margin + metrics.header + 20), divider)
  const field_bottom = metrics.margin + metrics.header + metrics.field
  assert.deepEqual(pixel(frame, width, 100, field_bottom - metrics.line), painter.palette.border)
})

test('a 2.53x wide frame stays intact and uses the generic floor for narrow text', () => {
  const metrics = metrics_of(2530)
  const painter = create_painter({ width: 1920, height: 800, milli: 2530, typeface: null })
  const frame = painter.paint({ title: 't', stage: 0, panes: [many_rows(3)] })
  assert.equal(frame.length, 1920 * 800 * 4)
  assert.equal(metrics.width, 1923)
  assert.deepEqual(pixel(frame, 1920, 0, 0), [0, 0, 0])
  assert.equal(alpha_at(frame, 1920, 0, 0), 0)
  assert.deepEqual(pixel(frame, 1920, metrics.margin, 400), painter.palette.border)
})

test('the frame has transparent corners, a translucent panel and opaque text', () => {
  const metrics = metrics_of(1500)
  const width = 1140, height = 840
  const painter = create_painter({ width, height, milli: 1500, typeface: null })
  const frame = painter.paint(three_panes())
  assert.equal(alpha_at(frame, width, 0, 0), 0, 'the outer corner is transparent')
  assert.equal(alpha_at(frame, width, metrics.margin, metrics.margin), 0, 'the rounded corner is transparent')
  const centre_x = Math.round(width / 2), clear_y = 400
  assert.equal(alpha_at(frame, width, centre_x, clear_y), PANEL_ALPHA)
  assert.deepEqual(pixel(frame, width, centre_x, clear_y), premult(painter.palette.panel))
  const text = painter.palette.text
  let glyph_pixels = 0
  for (let at = 0; at < frame.length; at += 4) {
    if (frame[at + 2] !== text[0] || frame[at + 1] !== text[1] || frame[at] !== text[2]) continue
    assert.equal(frame[at + 3], 255, 'text pixels stay fully opaque')
    glyph_pixels += 1
  }
  assert.ok(glyph_pixels > 0, 'the view paints text')
})

test('bar geometry scales height and dock width', () => {
  const config = normalize_config({ height: 24, dock_width: 96 })
  assert.deepEqual(scaled_geometry(config, 1000), { height: 24, dock_width: 96 })
  assert.deepEqual(scaled_geometry(config, 750), { height: 18, dock_width: 72 })
  assert.deepEqual(scaled_geometry(config, 1500), { height: 36, dock_width: 144 })
  assert.deepEqual(scaled_geometry(config, 2000), { height: 48, dock_width: 192 })
})

test('bar geometry clamps to the config limits', () => {
  const tall = normalize_config({ height: 128, dock_width: 512 })
  assert.deepEqual(scaled_geometry(tall, 2000), { height: 128, dock_width: 512 })
  const short = normalize_config({ height: 8, dock_width: 0 })
  assert.deepEqual(scaled_geometry(short, 750), { height: 8, dock_width: 0 })
})
