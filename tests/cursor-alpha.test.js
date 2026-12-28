// cursor-alpha — ARGB cursor pixmaps keep their alpha and are straightened
// from premultiplied XRender colour before they reach the cursor plane.

import { assert, test } from 'test:runner'
import { cursor_from_pixmaps, set_cursor } from '../src/backend/cursor.js'
import { renderer_of } from '../src/server/render_ops.js'
import { drawable_image } from '../src/server/drawables.js'
import { create_state } from '../src/server/state.js'

const headless = () => {
  const state = create_state({ width: 16, height: 8 })
  state.backend = { headless: true, display: { poll_fds: [] } }
  return state
}

let next_id = 0x520000

const pixmap = (state, depth, width, height) => {
  const record = { type: 'pixmap', id: next_id++, width, height, depth, attributes: {}, children: [] }
  state.resources.set(record.id, record)
  return record
}

const upload = async (state, record, bytes) => {
  const image = drawable_image(state, record)
  await renderer_of(state).upload(image, {
    x: 0,
    y: 0,
    width: record.width,
    height: record.height,
    stride: record.width * 4,
    bytes: Uint8Array.from(bytes),
  })
}

const pixel_at = (bytes, width, x, y) => [...bytes.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)]
const alpha_at = (bytes, width, x, y) => bytes[(y * width + x) * 4 + 3]

const white_clear = [255, 255, 255, 0]

await test('a depth-32 cursor keeps its transparent white pixels transparent', async () => {
  const state = headless()
  const source = pixmap(state, 32, 2, 2)
  const bytes = [...white_clear, ...white_clear, ...white_clear, 255, 255, 255, 255]
  await upload(state, source, bytes)
  await cursor_from_pixmaps(state, source, null, null, null)
  assert.equal(alpha_at(state.cursorPixels, 2, 0, 0), 0, 'a transparent white corner is a hole')
  assert.deepEqual(pixel_at(state.cursorPixels, 2, 1, 1), [255, 255, 255, 255], 'the opaque interior stays white')
})

await test('a premultiplied ARGB cursor is unpremultiplied on the way out', async () => {
  const state = headless()
  const source = pixmap(state, 32, 1, 1)
  await upload(state, source, [128, 128, 128, 128])
  await cursor_from_pixmaps(state, source, null, null, null)
  assert.deepEqual(pixel_at(state.cursorPixels, 1, 0, 0), [255, 255, 255, 128], 'half-alpha white becomes straight')
})

await test('a 1-bit source with a 1-bit mask keeps opaque fore/back semantics', async () => {
  const state = headless()
  const source = pixmap(state, 1, 2, 2)
  const mask = pixmap(state, 1, 2, 2)
  const fore = { red: 0xffff, green: 0, blue: 0 }
  const back = { red: 0, green: 0, blue: 0xffff }
  await upload(state, source, [255, 255, 255, 255, 255, 255, 255, 255, 0, 0, 0, 255, 0, 0, 0, 255])
  await upload(state, mask, [255, 255, 255, 255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 255])
  await cursor_from_pixmaps(state, source, mask, fore, back)
  assert.deepEqual(pixel_at(state.cursorPixels, 2, 0, 0), [0, 0, 255, 255], 'a lit source pixel uses the foreground')
  assert.equal(alpha_at(state.cursorPixels, 2, 1, 0), 0, 'the mask still cuts a hole')
  assert.equal(alpha_at(state.cursorPixels, 2, 0, 1), 0, 'mask gaps ignore a lit source')
  assert.deepEqual(pixel_at(state.cursorPixels, 2, 1, 1), [255, 0, 0, 255], 'an unlit source pixel uses the background')
})

await test('the default cursor has transparent corners and an opaque arrow body', () => {
  const state = headless()
  set_cursor(state, 'default')
  const pixels = state.cursorPixels
  assert.equal(alpha_at(pixels, 32, 0, 0), 0, 'the top-left corner is a hole')
  assert.equal(alpha_at(pixels, 32, 31, 31), 0, 'the far corner is a hole')
  assert.equal(alpha_at(pixels, 32, 8, 9), 255, 'the arrow body is opaque')
})
