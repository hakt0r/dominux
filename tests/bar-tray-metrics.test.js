import { assert, test } from 'test:runner'
import { bar_layout } from '../src/bar/paint.js'
import { status_metrics } from '../src/tray/metrics.js'
import { create_dock_model } from '../src/tray/xembed.js'

const bar_model_of = (icons = []) => ({
  left: [],
  workspaces: [],
  title: '',
  gauges: [],
  elements: [],
  icons,
  clock: '12:34',
  day: '2026/12/27',
})

test('status_metrics derives shared SNI and dock slot metrics', () => {
  const metrics = status_metrics({ height: 24 })
  assert.equal(metrics.icon_size, 16)
  assert.equal(metrics.icon_gap, 5)
  assert.equal(metrics.dock_slot, 24)
  assert.equal(metrics.dock_gap, 0)
  assert.equal(metrics.dock_capacity, 0)
  assert.equal(status_metrics({ height: 24, dockWidth: 96 }).dock_capacity, 4)
  const narrow = status_metrics({ height: 24, dockWidth: 8 })
  assert.equal(narrow.dock_slot, 8)
  assert.equal(narrow.dock_capacity, 1)
  assert.equal(status_metrics({ height: 24, scaleMilli: 2000 }).icon_size, 32)
})

test('bar_layout shares the dock slot metrics with the SNI strip and dock model', () => {
  const layout = bar_layout({
    width: 960,
    height: 24,
    tray: true,
    dock_width: 96,
    model: bar_model_of([
      { key: 'a', icon: null, glyph: 'x', tone: 'text' },
      { key: 'b', icon: null, glyph: 'y', tone: 'text' },
    ]),
  })
  const metrics = status_metrics({ height: 24, dockWidth: 96 })
  assert.equal(layout.sni.size, metrics.icon_size)
  assert.equal(layout.dock.slot_size, metrics.dock_slot)
  assert.equal(layout.dock.gap, metrics.dock_gap)
  assert.equal(layout.dock.capacity, metrics.dock_capacity)
  assert.ok(layout.sni.x + layout.sni.width <= layout.dock.x, 'SNI icons stay left of the dock')
  const dock = create_dock_model({ width: layout.dock.width, height: 24 })
  assert.equal(dock.capacity(), layout.dock.capacity)
  for (let index = 0; index < layout.dock.capacity; index++) {
    assert.deepEqual(dock.dock(0x100 + index), { x: index * layout.dock.slot_size, width: layout.dock.slot_size })
  }
  assert.equal(dock.overflow(), 0)
  assert.equal(dock.dock(0x200), null, 'the dock refuses a slot past the bar layout capacity')
})

test('a HiDPI bar derives one integer icon and dock size that fits', () => {
  const metrics = status_metrics({ height: 61 })
  assert.equal(metrics.icon_size, 41)
  assert.ok(metrics.icon_size <= 61)
  const dock = status_metrics({ height: 61, dockWidth: 243 })
  assert.equal(dock.dock_slot, 60)
  assert.equal(dock.dock_capacity, 4)
  assert.ok(dock.dock_slot * dock.dock_capacity <= 243, 'four dock slots fit the scaled dock width')
  const model = create_dock_model({ width: 243, height: 61 })
  assert.equal(model.icon_size(), 60)
  assert.equal(model.capacity(), 4)
  assert.ok(status_metrics({ height: 8 }).icon_size <= 8, 'a short bar never overflows its icons')
})

test('a narrow dock clamps capacity consistently with the bar layout', () => {
  const layout = bar_layout({
    width: 400,
    height: 24,
    tray: true,
    dock_width: 8,
    model: bar_model_of(),
  })
  assert.equal(layout.dock.width, 8)
  assert.equal(layout.dock.slot_size, 8)
  assert.equal(layout.dock.capacity, 1)
  const dock = create_dock_model({ width: layout.dock.width, height: 24 })
  assert.equal(dock.capacity(), 1)
  assert.deepEqual(dock.dock(0x1), { x: 0, width: 8 })
  assert.equal(dock.dock(0x2), null)
})

test('the dock width follows the number of docked icons', () => {
  const layout_of_count = (dock_count) =>
    bar_layout({ width: 960, height: 24, tray: true, dock_width: 96, dock_count, model: bar_model_of() })
  assert.equal(layout_of_count(0).dock.width, 0)
  assert.equal(layout_of_count(0).dock.capacity, 0)
  assert.equal(layout_of_count(2).dock.width, 48)
  assert.equal(layout_of_count(2).dock.capacity, 2)
  assert.equal(layout_of_count(9).dock.width, 96)
})
