// cursor — one cursor policy per backend plus the shapes the nested host proxies.

import { assert, test } from 'test:runner'
import { compose, cursor_in_backend } from '../src/backend/compositor.js'
import { cursor_from_pixmaps, cursor_plane_size, CURSOR_WIDTH, set_cursor } from '../src/backend/cursor.js'
import { load_shim, read_bytes } from '../src/backend/shim.js'
import * as S from '../src/backend/structs.js'
import { renderer_of } from '../src/server/render_ops.js'
import { drawable_image } from '../src/server/drawables.js'
import { create_state } from '../src/server/state.js'
import { apply_cursor } from 'rt:x11/server/core/cursor.js'

const the_null = () => null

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

await test('the default pointer is the bundled 32x32 arrow with its tip on the hotspot', () => {
  const state = headless()
  set_cursor(state, 'default')
  const pixels = state.cursorPixels
  assert.equal(state.cursor.width, 32, 'the sprite keeps its own size')
  assert.equal(state.cursor.height, 32, 'the sprite keeps its own size')
  assert.equal(state.cursor.hotspotX, 7, 'the hotspot sits on the left-pointing tip')
  assert.equal(state.cursor.hotspotY, 1, 'the hotspot sits on the tip')
  assert.equal(pixels.length, 32 * 32 * 4, 'the sprite is a straight-alpha BGRA image')
  assert.ok(pixels[(1 * 32 + 7) * 4 + 3] > 0, 'the tip is painted')
  assert.equal(pixels[(1 * 32 + 24) * 4 + 3], 0, 'the right-handed tip corner stays transparent')
  assert.equal(pixels[(31 * 32 + 31) * 4 + 3], 0, 'the far corner stays transparent')
})

await test('the default pointer paints the bundled arrow with its tip on the pointer', async () => {
  const state = create_state({ width: 320, height: 200 })
  state.backend = { headless: true, display: { poll_fds: [] } }
  state.input.pointer.x = 100
  state.input.pointer.y = 100
  set_cursor(state, 'default')
  const renderer = renderer_of(state)
  compose(state)
  await renderer.flush({ wait: true })
  const tip = await renderer.readback(state.backend.scanoutImage, { x: 100, y: 100, width: 1, height: 1 })
  assert.ok(tip[0] + tip[1] + tip[2] > 0, 'the arrow tip lands on the pointer')
  const body = await renderer.readback(state.backend.scanoutImage, { x: 108, y: 109, width: 1, height: 1 })
  assert.ok(body[0] + body[1] + body[2] > 0, 'the body is drawn down-right of the tip')
})

await test('the I-beam glyph is a beam with serifs, not a block', () => {
  const state = headless()
  set_cursor(state, 'text')
  const pixels = state.cursorPixels
  assert.equal(state.cursor.hotspotX, 11, 'the I-beam hotspot sits on the stem')
  assert.equal(state.cursor.hotspotY, 12, 'the I-beam hotspot sits mid-height')
  assert.equal(alpha_at(pixels, 11, 12), 255, 'the stem is lit')
  assert.equal(alpha_at(pixels, 10, 2), 255, 'the top serif is lit')
  assert.equal(alpha_at(pixels, 14, 21), 255, 'the bottom serif is lit')
  assert.equal(alpha_at(pixels, 0, 0), 0, 'the corner stays transparent')
  assert.equal(alpha_at(pixels, 8, 12), 0, 'the gap beside the rim stays transparent')
})

// A one-colour I-beam vanished over a terminal whose background matched it. The
// sprite needs a white core and its own dark rim to stay visible either way.
await test('the built-in glyph cursors carry a contrasting rim', () => {
  const state = headless()
  set_cursor(state, 'text')
  const pixels = state.cursorPixels
  const core = pixels[(12 * CURSOR_WIDTH + 11) * 4]
  const rim = pixels[(12 * CURSOR_WIDTH + 10) * 4]
  assert.equal(core, 255, 'the stem is white')
  assert.equal(alpha_at(pixels, 11, 12), 255, 'the core is opaque')
  assert.ok(rim < core, 'the pixel beside the stem is the dark rim')
  assert.equal(alpha_at(pixels, 10, 12), 255, 'the rim is opaque, not a hole')
  assert.notEqual(core, rim, 'core and rim keep their contrast')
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

// i9xx accepts only square power-of-two cursor sizes: a 32x32 framebuffer is
// rejected with EINVAL even though the reported cap is 256x256.
await test('cursor framebuffers are square powers of two within the hardware cap', () => {
  assert.equal(cursor_plane_size(24, 24, 256, 256), 64, 'the smallest supported buffer is 64x64')
  assert.equal(cursor_plane_size(64, 24, 256, 256), 64, 'a 64-wide image still fits 64x64')
  assert.equal(cursor_plane_size(96, 40, 256, 256), 128, 'a larger image grows to the next power of two')
  assert.equal(cursor_plane_size(256, 256, 256, 256), 256, 'the cap itself is usable')
  assert.equal(cursor_plane_size(257, 24, 256, 256), 0, 'an image above the cap has no valid buffer')
  assert.equal(cursor_plane_size(24, 24, 32, 32), 0, 'a cap below 64 cannot host a cursor')
  assert.equal(cursor_plane_size(0, 24, 256, 256), 0, 'an empty image is invalid')
})

const shim = await load_shim().catch(the_null)

if (shim !== null) {
  await test('drm_mode_cursor2 carries signed coordinates and hotspots in the kernel layout', async () => {
    assert.equal(S.CURSOR2.size, 36, 'drm_mode_cursor2 is 36 bytes on x86-64')
    assert.equal(S.CURSOR.size, 28, 'the legacy drm_mode_cursor is 28 bytes')
    const ptr = await shim.alloc(S.CURSOR2.size)
    await S.write_cursor2(ptr, {
      flags: 3,
      crtcId: 0x97,
      x: -5,
      y: 7,
      width: 64,
      height: 64,
      handle: 0x1234,
      hotX: -2,
      hotY: 3,
    })
    const bytes = await read_bytes(ptr, S.CURSOR2.size)
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    await shim.free(ptr)
    assert.equal(view.getUint32(0, true), 3, 'BO|MOVE')
    assert.equal(view.getUint32(4, true), 0x97, 'crtc id')
    assert.equal(view.getInt32(8, true), -5, 'x is signed')
    assert.equal(view.getInt32(12, true), 7, 'y is signed')
    assert.equal(view.getUint32(16, true), 64, 'framebuffer width')
    assert.equal(view.getUint32(20, true), 64, 'framebuffer height')
    assert.equal(view.getUint32(24, true), 0x1234, 'gem handle')
    assert.equal(view.getInt32(28, true), -2, 'hot_x is signed')
    assert.equal(view.getInt32(32, true), 3, 'hot_y is signed')
  })
}
