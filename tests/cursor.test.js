// cursor — one cursor policy per backend plus the shapes the nested host proxies.

import { test, assert } from 'test:runner'
import { compose, cursor_in_backend } from '../src/backend/compositor.js'
import { CURSOR_WIDTH, set_cursor, cursor_from_pixmaps } from '../src/backend/cursor.js'
import { renderer_of } from '../src/server/render_ops.js'
import { drawable_image } from '../src/server/drawables.js'
import { create_state } from '../src/server/state.js'
import { apply_cursor } from '../src/server/core/cursor.js'

const headless = () => {
  const state = create_state({ width: 16, height: 8 })
  state.backend = { headless: true, display: { poll_fds: [] } }
  return state
}

const solid = (width, height, value) => {
  const bytes = new Uint8Array(width * height * 4)
  for (let index = 0; index < width * height; index++) bytes.fill(value, index * 4, index * 4 + 4)
  return bytes
}

const attach_cursor = async (state, width, height) => {
  const renderer = renderer_of(state)
  const image = renderer.image(width, height)
  await renderer.upload(image, { x: 0, y: 0, width, height, stride: width * 4, bytes: solid(width, height, 0xff) })
  state.cursorImage = image
  state.cursor = { width, height, hotspotX: 0, hotspotY: 0 }
  state.cursorVisible = true
  state.input.pointer.x = 2
  state.input.pointer.y = 2
  return renderer
}

const pixel_at = async (state, renderer, x, y) => {
  await renderer.flush({ wait: true })
  const pixels = await renderer.readback(state.backend.scanoutImage, { x, y, width: 1, height: 1 })
  return [...pixels]
}

const alpha_at = (pixels, x, y) => pixels[(y * CURSOR_WIDTH + x) * 4 + 3]

await test('the compositor draws the pointer only when no backend owns it', async () => {
  const state = headless()
  const renderer = await attach_cursor(state, 2, 2)
  assert.equal(cursor_in_backend(state), false, 'headless keeps the composited pointer')
  compose(state)
  assert.deepEqual(await pixel_at(state, renderer, 2, 2), [0xff, 0xff, 0xff, 0xff], 'the headless pointer is painted')
})

await test('a hardware cursor plane keeps the pointer out of the scanout', async () => {
  const state = headless()
  state.backend.cursorInHardware = true
  const renderer = await attach_cursor(state, 2, 2)
  assert.equal(cursor_in_backend(state), true, 'the DRM cursor plane owns the pointer')
  compose(state)
  assert.deepEqual(await pixel_at(state, renderer, 2, 2), [0, 0, 0, 0xff], 'no cursor is burned into the frame')
})

await test('the nested backend proxies the pointer instead of compositing it', async () => {
  const state = headless()
  state.backend.cursorProxied = true
  const renderer = await attach_cursor(state, 2, 2)
  assert.equal(cursor_in_backend(state), true, 'the host X server draws the nested pointer')
  compose(state)
  assert.deepEqual(await pixel_at(state, renderer, 2, 2), [0, 0, 0, 0xff], 'no cursor is burned into the frame')
})

await test('the I-beam glyph is a beam with serifs, not a block', () => {
  const state = headless()
  set_cursor(state, 'text')
  const pixels = state.cursorPixels
  assert.equal(state.cursor.hotspotX, 11, 'the I-beam hotspot sits on the stem')
  assert.equal(state.cursor.hotspotY, 12, 'the I-beam hotspot sits mid-height')
  assert.equal(alpha_at(pixels, 11, 12), 255, 'the stem is lit')
  assert.equal(alpha_at(pixels, 9, 0), 255, 'the top serif is lit')
  assert.equal(alpha_at(pixels, 14, 23), 255, 'the bottom serif is lit')
  assert.equal(alpha_at(pixels, 0, 0), 0, 'the corner stays transparent')
  assert.equal(alpha_at(pixels, 9, 12), 0, 'the gap beside the stem stays transparent')
})

await test('a pixmap cursor keeps its hotspot, mask and colours', async () => {
  const state = headless()
  const pixmap = { type: 'pixmap', id: 0x510001, width: 2, height: 2, depth: 8, attributes: {}, children: [] }
  state.resources.set(pixmap.id, pixmap)
  const renderer = renderer_of(state)
  const image = drawable_image(state, pixmap)
  const bytes = new Uint8Array([16, 0, 0, 255, 16, 0, 0, 255, 16, 0, 0, 255, 0, 0, 0, 255])
  await renderer.upload(image, { x: 0, y: 0, width: 2, height: 2, stride: 8, bytes })
  const fore = { red: 0xffff, green: 0, blue: 0 }
  const back = { red: 0, green: 0, blue: 0xffff }
  await cursor_from_pixmaps(state, pixmap, null, fore, back, 1, 0)
  assert.equal(state.cursor.hotspotX, 1, 'the request hotspot is honoured')
  assert.equal(state.cursor.width, 2, 'the source pixmap sets the width')
  assert.deepEqual([...state.cursorPixels.subarray(0, 4)], [0, 0, 0xff, 0xff], 'masked pixels use the foreground')
  assert.deepEqual([...state.cursorPixels.subarray(12, 16)], [0xff, 0, 0, 0xff], 'alpha-only pixels use the background')
})

await test('a picture cursor without colours falls back to a named shape', () => {
  const state = headless()
  const cursor = { type: 'cursor', kind: 'picture', id: 0x400001, owner: 1, source: 0x200014, x: 3, y: 4 }
  assert.equal(cursor.fore, undefined, 'the fixture carries no foreground colour')
  assert.equal(cursor.back, undefined, 'the fixture carries no background colour')
  assert.doesNotThrow(() => apply_cursor(state, cursor), 'a colourless picture cursor must not throw')
  assert.ok(state.cursor, 'the cursor becomes active')
  assert.equal(state.cursor.name, 'default', 'the fallback is a named builtin shape')
  assert.equal(state.cursor.sourceId, cursor.id, 'the active cursor tracks its resource id')
})

await test('an unknown cursor record is ignored', () => {
  const state = headless()
  const active = state.cursor
  assert.equal(apply_cursor(state, { type: 'window', id: 0x400002 }), null, 'a non-cursor record is ignored')
  assert.equal(state.cursor, active, 'the active cursor is unchanged')
})
