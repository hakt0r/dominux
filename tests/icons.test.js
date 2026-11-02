// icons — the SNI pixmap compositor and the bar strip that reserves room for it.

import { test, assert } from 'test:runner'
import { bar_layout } from '../src/bar/paint.js'
import { draw_icon, icon_box } from '../src/bar/icons.js'

const canvas = (width, height) => {
  const frame = new Uint8Array(width * height * 4)
  for (let at = 0; at < frame.length; at += 4) frame[at + 3] = 0xff
  return frame
}
const pixel = (frame, width, x, y) => Array.from(frame.subarray((y * width + x) * 4, (y * width + x) * 4 + 4))

test('draw_icon blends straight RGBA over the BGRA frame', () => {
  const frame = canvas(4, 4)
  const icon = { width: 2, height: 2, rgba: new Uint8Array([255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 0, 0, 0, 255]) }
  assert.equal(draw_icon(frame, 4, 4, icon, 1, 1, 2), true)
  assert.deepEqual(pixel(frame, 4, 1, 1), [0, 0, 255, 255], 'opaque red')
  assert.deepEqual(pixel(frame, 4, 2, 1), [0, 128, 0, 255], 'half green over black')
  assert.deepEqual(pixel(frame, 4, 1, 2), [0, 0, 0, 255], 'transparent leaves the frame alone')
  assert.deepEqual(pixel(frame, 4, 2, 2), [0, 0, 0, 255], 'opaque black')
  assert.deepEqual(pixel(frame, 4, 0, 0), [0, 0, 0, 255], 'outside the slot')
})

test('icon_box centres a scaled icon in its square slot', () => {
  assert.deepEqual(icon_box({ width: 4, height: 2, rgba: new Uint8Array(32) }, 10, 5, 4), { x: 10, y: 6, width: 4, height: 2 })
  assert.deepEqual(icon_box({ width: 44, height: 44, rgba: new Uint8Array(44 * 44 * 4) }, 0, 0, 22), { x: 0, y: 0, width: 22, height: 22 })
  assert.equal(icon_box(null, 0, 0, 16), null)
})

test('draw_icon clips at the frame edge', () => {
  const frame = canvas(3, 3)
  const icon = { width: 4, height: 4, rgba: new Uint8Array(64).fill(0xff) }
  assert.equal(draw_icon(frame, 3, 3, icon, -1, -1, 4), true)
  assert.deepEqual(pixel(frame, 3, 0, 0), [255, 255, 255, 255], 'the visible corner is painted')
  assert.equal(draw_icon(frame, 3, 3, icon, 10, 10, 4), true)
  assert.equal(draw_icon(frame, 3, 3, { width: 0, height: 0, rgba: new Uint8Array(0) }, 0, 0, 4), false)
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
    width: 800, height: 24, scale: 2, dock_width: 96,
    model: { left: [], workspaces: [], title: '', gauges: [], clock: '12:34', day: '', elements: [], icons: [] },
  })
  assert.equal(layout.sni.width, 0)
  assert.equal(layout.sni.slots.length, 0)
})
