// launcher dpi — the pure geometry behind the scaled launcher and bar.

import { assert, test } from 'test:runner'
import { create_painter, metrics_of } from '../src/launcher/paint.js'
import { view_height } from '../src/launcher/main.js'
import { normalize_config, scaled_geometry } from '../src/bar/config.js'
import { mix } from '../src/bar/theme.js'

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

test('metrics at 1x are today’s constants', () => {
  assert.deepEqual(metrics_of(1000), {
    ratio: 1,
    bitmap_scale: 1,
    width: 760,
    header: 46,
    field: 34,
    row: 30,
    footer: 30,
    pad: 12,
    mono: 20,
    mono_gap: 10,
    caret: 7,
    min_height: 180,
    max_height: 560,
    text_x: 48,
  })
})

test('metrics at 1.5x round every constant', () => {
  assert.deepEqual(metrics_of(1500), {
    ratio: 1.5,
    bitmap_scale: 2,
    width: 1140,
    header: 69,
    field: 51,
    row: 45,
    footer: 45,
    pad: 18,
    mono: 30,
    mono_gap: 15,
    caret: 11,
    min_height: 270,
    max_height: 840,
    text_x: 72,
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

test('view_height with one argument is unchanged', () => {
  assert.equal(view_height({ panes: [] }), 180)
  assert.equal(view_height({ panes: [many_rows(4)] }), 46 + 30 + 34 + 120)
  assert.equal(view_height({ panes: [many_rows(15)] }), 560)
  assert.equal(view_height({ panes: [pane({}), pane({ open: false, active: true, rows: [row('x')] })] }), 180)
})

test('view_height scales and the clamp scales with it', () => {
  assert.equal(view_height({ panes: [many_rows(4)] }, 1500), 69 + 45 + 51 + 180)
  assert.equal(view_height({ panes: [many_rows(15)] }, 1500), 840)
  assert.equal(view_height({ panes: [] }, 2000), 360)
})

test('the painter sizes the frame by the scaled window and paints a 3-pane view', () => {
  const painter = create_painter({ width: 1140, height: 840, milli: 1500, typeface: null })
  const frame = painter.paint(three_panes())
  assert.equal(frame.length, 1140 * 840 * 4)
  assert.deepEqual(pixel(frame, 1140, 100, 0), painter.palette.panel)
  assert.deepEqual(pixel(frame, 1140, 100, metrics_of(1500).header - 1), painter.palette.border)
})

test('a row at 2x lands where the 2x metrics say', () => {
  const width = 1520
  const height = 1120
  const metrics = metrics_of(2000)
  const painter = create_painter({ width, height, milli: 2000, typeface: null })
  const frame = painter.paint({ title: 't', stage: 0, panes: [many_rows(2)] })
  const top = metrics.header + metrics.field
  const highlight = mix(painter.palette.panel, painter.palette.text, 0.08)
  assert.deepEqual(pixel(frame, width, 20, top + 5), highlight)
  assert.deepEqual(pixel(frame, width, 20, top - 4), painter.palette.panel)
})

test('the painter fills in omitted panes so the sentence never collapses', () => {
  const width = 760
  const height = 300
  const metrics = metrics_of(1000)
  const painter = create_painter({ width, height, milli: 1000, typeface: null })
  const frame = painter.paint({ title: 't', stage: 0, panes: [many_rows(1)] })
  assert.deepEqual(pixel(frame, width, 253, 60), painter.palette.border)
  assert.deepEqual(pixel(frame, width, 507, 60), painter.palette.border)
  assert.deepEqual(pixel(frame, width, 100, metrics.header + metrics.field - 1), painter.palette.border)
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
