// icons — the slot geometry the shader blits an SNI pixmap into.

import { assert, test } from 'test:runner'
import { bar_layout } from '../src/bar/paint.js'
import { icon_box } from '../src/bar/icons.js'

test('icon_box centres a scaled icon in its square slot', () => {
  assert.deepEqual(icon_box({ width: 4, height: 2, rgba: new Uint8Array(32) }, 10, 5, 4), {
    x: 10,
    y: 6,
    width: 4,
    height: 2,
  })
  assert.deepEqual(icon_box({ width: 44, height: 44, rgba: new Uint8Array(44 * 44 * 4) }, 0, 0, 22), {
    x: 0,
    y: 0,
    width: 22,
    height: 22,
  })
  assert.equal(icon_box(null, 0, 0, 16), null)
})

test('icon_box rejects an empty pixmap', () => {
  assert.equal(icon_box({ width: 0, height: 0, rgba: new Uint8Array(0) }, 0, 0, 4), null)
})

test('icon_box never overflows its slot and keeps integer pixels', () => {
  const wide = { width: 40, height: 10, rgba: new Uint8Array(400) }
  const box = icon_box(wide, 5, 5, 16)
  assert.ok(box.width <= 16 && box.height <= 16)
  assert.ok(box.x >= 5 && box.y >= 5 && box.x + box.width <= 21 && box.y + box.height <= 21)
  for (const value of [box.x, box.y, box.width, box.height]) assert.ok(Number.isInteger(value))
})

test('the layout puts providers at the edge, gauges left of them, the SNI strip by the dock', () => {
  const model = {
    left: [],
    workspaces: [],
    title: '',
    gauges: [],
    clock: '12:34',
    day: '2026/11/01',
    elements: [{ id: 'net', text: 'eth', tone: 'text' }],
    icons: [
      { key: 'svc:/item/1', icon: null, glyph: 'x', tone: 'text' },
      { key: 'svc:/item/2', icon: null, glyph: 'y', tone: 'warn' },
    ],
  }
  const layout = bar_layout({ width: 1280, height: 24, model, scale: 2, tray: true, dock_width: 96 })
  assert.equal(layout.sni.slots.length, 2)
  assert.ok(layout.sni.width > 0)
  assert.ok(layout.sni.x + layout.sni.width <= layout.dock.x + 1, 'icons sit left of the dock')
  const icon = layout.sni.slots[1]
  assert.ok(icon.x + icon.size <= layout.dock.x + 1, 'the last icon clears the dock')
  const last = layout.slots[layout.slots.length - 1]
  assert.equal(last.x + last.width, layout.right_limit, 'providers own the right edge')
  assert.ok(layout.gauge_right <= layout.slots[0].x, 'the gauge zone sits left of the providers')
  assert.ok(layout.slots.every((slot) => slot.x >= layout.sni.x + layout.sni.width), 'providers sit right of the icons')
  assert.equal(layout.sni.size, 16, 'a 24 px bar leaves a 16 px icon')
  assert.equal(layout.sni.y, 4, 'and centres it')
})

test('no icons leaves no reserved strip', () => {
  const layout = bar_layout({
    width: 800,
    height: 24,
    scale: 2,
    dock_width: 96,
    model: { left: [], workspaces: [], title: '', gauges: [], clock: '12:34', day: '', elements: [], icons: [] },
  })
  assert.equal(layout.sni.width, 0)
  assert.equal(layout.sni.slots.length, 0)
})

test('a HiDPI bar keeps the icon strip inset, integer and inside the bar', () => {
  const model = {
    left: [],
    workspaces: [],
    title: '',
    gauges: [],
    clock: '12:34',
    day: '',
    elements: [],
    icons: [
      { key: 'a', icon: null, glyph: 'x', tone: 'text' },
      { key: 'b', icon: null, glyph: 'y', tone: 'text' },
    ],
  }
  const layout = bar_layout({ width: 1280, height: 61, scale: 4, tray: true, dock_width: 243, model })
  assert.equal(layout.sni.size, 41, 'the icon fills two thirds of the 61 px bar')
  assert.equal(layout.sni.y, 10, 'the icon is inset and vertically centred')
  assert.ok(layout.sni.y + layout.sni.size <= 61, 'the icon never overflows the bar')
  for (const slot of layout.sni.slots) {
    assert.ok(Number.isInteger(slot.x) && Number.isInteger(slot.size), 'slots align to whole pixels')
    assert.ok(slot.x >= layout.sni.x && slot.x + slot.size <= layout.dock.x, 'icons clear the dock')
  }
  assert.ok(layout.sni.slots[1].x >= layout.sni.slots[0].x + layout.sni.size, 'icons never overlap')
})
