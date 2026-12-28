// fill-style — GC fill styles reaching the renderer through paint_rects.

import { assert, test } from 'test:runner'
import { paint_rects, renderer_of } from '../src/server/render_ops.js'
import { drawable_image } from '../src/server/drawables.js'
import { create_state } from '../src/server/state.js'

const TILE_BYTES = new Uint8Array([
  0x10,
  0x20,
  0x30,
  0xff,
  0x40,
  0x50,
  0x60,
  0xff,
  0x70,
  0x80,
  0x90,
  0xff,
  0xa0,
  0xb0,
  0xc0,
  0xff,
])

const headless_state = () => {
  const state = create_state({ width: 16, height: 16 })
  state.backend = { headless: true, display: { poll_fds: [] } }
  return state
}

const record_for = (state, record) => {
  state.resources.set(record.id, record)
  return record
}

const window_of = (state, id, width, height) =>
  record_for(state, { type: 'window', id, width, height, depth: 24, visual: 0x21, attributes: {} })

const tile_of = (state, id, width, height, bytes) => {
  const pixmap = record_for(state, { type: 'pixmap', id, width, height, depth: 24, attributes: {}, children: [] })
  renderer_of(state).queue({
    kind: 'upload',
    image: drawable_image(state, pixmap),
    x: 0,
    y: 0,
    width,
    height,
    stride: width * 4,
    bytes,
  })
  return pixmap
}

const gc_of = (tile, overrides = {}) => ({
  values: {
    fillStyle: 1,
    tile: tile?.id ?? 0,
    tileStippleXOrigin: 0,
    tileStippleYOrigin: 0,
    foreground: 0,
    ...overrides,
  },
})

const read = async (state, record, width, height) =>
  renderer_of(state).readback(drawable_image(state, record), { x: 0, y: 0, width, height })

const at = (pixels, width, x, y) => [...pixels.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)]

const tile_colors = {
  first: [0x10, 0x20, 0x30, 0xff],
  second: [0x40, 0x50, 0x60, 0xff],
  third: [0x70, 0x80, 0x90, 0xff],
  fourth: [0xa0, 0xb0, 0xc0, 0xff],
}

await test('FillTiled repeats a 2x2 tile across the rectangle', async () => {
  const state = headless_state()
  const target = window_of(state, 0x400101, 8, 8)
  const tile = tile_of(state, 0x500101, 2, 2, TILE_BYTES)
  paint_rects(state, target, gc_of(tile), [{ x: 0, y: 0, width: 8, height: 8 }], true)
  const pixels = await read(state, target, 8, 8)
  assert.deepEqual(at(pixels, 8, 0, 0), tile_colors.first, 'top-left is the first tile pixel')
  assert.deepEqual(at(pixels, 8, 1, 0), tile_colors.second, 'top-right is the second tile pixel')
  assert.deepEqual(at(pixels, 8, 2, 0), tile_colors.first, 'the tile repeats horizontally')
  assert.deepEqual(at(pixels, 8, 0, 1), tile_colors.third, 'bottom-left is the third tile pixel')
  assert.deepEqual(at(pixels, 8, 1, 1), tile_colors.fourth, 'bottom-right is the fourth tile pixel')
  assert.deepEqual(at(pixels, 8, 0, 2), tile_colors.first, 'the tile repeats vertically')
  assert.deepEqual(at(pixels, 8, 7, 7), tile_colors.fourth, 'the far corner uses the repeating phase')
})

await test('FillSolid ignores the tile and fills the foreground colour', async () => {
  const state = headless_state()
  const target = window_of(state, 0x400102, 4, 4)
  const tile = tile_of(state, 0x500102, 2, 2, TILE_BYTES)
  paint_rects(state, target, gc_of(tile, { fillStyle: 0, foreground: 0x00112233 }), [{
    x: 0,
    y: 0,
    width: 4,
    height: 4,
  }], true)
  const pixels = await read(state, target, 4, 4)
  assert.deepEqual(at(pixels, 4, 0, 0), [0x33, 0x22, 0x11, 0xff], 'the foreground pixel is used')
  assert.deepEqual(at(pixels, 4, 1, 0), [0x33, 0x22, 0x11, 0xff], 'the fill is uniform, not tiled')
})

await test('a missing tile leaves the rectangle untouched instead of throwing', async () => {
  const state = headless_state()
  const target = window_of(state, 0x400103, 4, 4)
  paint_rects(state, target, gc_of(null), [{ x: 0, y: 0, width: 4, height: 4 }], true)
  paint_rects(state, target, gc_of({ id: 0x999999 }), [{ x: 0, y: 0, width: 4, height: 4 }], true)
  const pixels = await read(state, target, 4, 4)
  assert.deepEqual(at(pixels, 4, 0, 0), [0, 0, 0, 0], 'no misleading solid fallback is drawn')
  assert.deepEqual(at(pixels, 4, 3, 3), [0, 0, 0, 0], 'the whole rectangle stays transparent')
})

await test('a 1x1 tile fills the rectangle with its single colour', async () => {
  const state = headless_state()
  const target = window_of(state, 0x400104, 4, 3)
  const tile = tile_of(state, 0x500104, 1, 1, new Uint8Array([0x11, 0x22, 0x33, 0xff]))
  paint_rects(state, target, gc_of(tile), [{ x: 0, y: 0, width: 4, height: 3 }], true)
  const pixels = await read(state, target, 4, 3)
  assert.deepEqual(at(pixels, 4, 0, 0), [0x11, 0x22, 0x33, 0xff], 'top-left')
  assert.deepEqual(at(pixels, 4, 3, 2), [0x11, 0x22, 0x33, 0xff], 'bottom-right')
})

await test('the tile origin phases the pattern inside the rectangle', async () => {
  const state = headless_state()
  const target = window_of(state, 0x400105, 4, 2)
  const tile = tile_of(state, 0x500105, 2, 2, TILE_BYTES)
  paint_rects(state, target, gc_of(tile, { tileStippleXOrigin: 1 }), [{ x: 0, y: 0, width: 4, height: 2 }], true)
  const pixels = await read(state, target, 4, 2)
  assert.deepEqual(at(pixels, 4, 0, 0), tile_colors.second, 'x=0 shows tile column 1')
  assert.deepEqual(at(pixels, 4, 1, 0), tile_colors.first, 'x=1 shows tile column 0')
  assert.deepEqual(at(pixels, 4, 2, 0), tile_colors.second, 'the phase repeats every two columns')
})

await test('tiled cells are clipped to the filled rectangle', async () => {
  const state = headless_state()
  const target = window_of(state, 0x400106, 12, 12)
  const tile = tile_of(state, 0x500106, 2, 2, TILE_BYTES)
  paint_rects(state, target, gc_of(tile), [{ x: 2, y: 2, width: 8, height: 8 }], true)
  const pixels = await read(state, target, 12, 12)
  assert.deepEqual(at(pixels, 12, 0, 0), [0, 0, 0, 0], 'the cell does not bleed above the rectangle')
  assert.deepEqual(at(pixels, 12, 1, 2), [0, 0, 0, 0], 'the cell does not bleed left of the rectangle')
  assert.deepEqual(at(pixels, 12, 2, 2), tile_colors.first, 'the first cell lands at the rectangle origin')
  assert.deepEqual(at(pixels, 12, 3, 2), tile_colors.second, 'the tile advances inside the rectangle')
  assert.deepEqual(at(pixels, 12, 9, 9), tile_colors.fourth, 'the last in-bounds cell keeps the phase')
})

await test('PolyRectangle edges stay solid under FillTiled', async () => {
  const state = headless_state()
  const target = window_of(state, 0x400107, 8, 8)
  const tile = tile_of(state, 0x500107, 2, 2, TILE_BYTES)
  paint_rects(state, target, gc_of(tile, { foreground: 0x00ff0000 }), [{ x: 0, y: 0, width: 8, height: 8 }], false)
  const pixels = await read(state, target, 8, 8)
  assert.deepEqual(at(pixels, 8, 0, 0), [0, 0, 0xff, 0xff], 'the top edge is the solid foreground')
  assert.deepEqual(at(pixels, 8, 7, 0), [0, 0, 0xff, 0xff], 'the top-right edge is solid')
  assert.deepEqual(at(pixels, 8, 4, 4), [0, 0, 0, 0], 'the interior is not filled at all')
})
