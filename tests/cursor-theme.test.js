// cursor-theme — themed and app cursors are snapshotted at creation, keep
// straight BGRA for XFixes and premultiplied BGRA for the plane, and the
// built-in shapes are antialiased with Xorg's left/right pointer handedness.
import { assert, test } from 'test:runner'
import { cursor_from_pixmaps, set_cursor } from '../src/backend/cursor.js'
import { BUILTIN_SHAPES } from '../src/backend/cursor-art.js'
import { drawable_destroy, drawable_image } from '../src/server/drawables.js'
import { renderer_of } from '../src/server/render_ops.js'
import { create_state } from '../src/server/state.js'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { apply_cursor } from 'rt:x11/server/core/cursor.js'
import {
  active_cursor_name,
  change_cursor,
  change_cursor_by_name,
  get_cursor_name,
  set_cursor_name,
} from '../../../js/rt/x11/server/ext/xfixes-cursor.js'
import { reader } from 'rt:x11/server/protocol/reader.js'
import { open_client, request, send, u16, u32 } from './wire.js'
import {
  alpha_at,
  ctx_of,
  edge_pixels,
  headless,
  make_cursor,
  next_cursor,
  next_picture,
  next_pixmap,
  picture_of,
  pixel_at,
  upload_pixmap,
} from './cursor-theme-helpers.js'
await test('the built-in arrow follows Xorg handedness: left_ptr points up-left, right_ptr is the flip', () => {
  const left = BUILTIN_SHAPES.left_ptr
  const right = BUILTIN_SHAPES.right_ptr
  assert.equal(BUILTIN_SHAPES.default, left, 'default is left_ptr')
  assert.equal(left.hotspotX, 7, 'left_ptr hotspot is the upper-left tip')
  assert.equal(left.hotspotY, 1, 'left_ptr hotspot is the upper-left tip')
  assert.equal(right.hotspotX, 24, 'right_ptr is flipped to the upper-right tip')
  assert.equal(right.hotspotY, 1, 'right_ptr shares the tip height')
  assert.equal(left.hotspotX + right.hotspotX, left.width - 1, 'the two hotspots mirror')
  assert.ok(alpha_at(left.bytes, left.width, 7, 1) > 0, 'the left tip is painted')
  assert.equal(alpha_at(left.bytes, left.width, 24, 1), 0, 'the right-handed tip is empty on left_ptr')
  assert.equal(alpha_at(right.bytes, right.width, 7, 1), 0, 'the left-handed tip is empty on right_ptr')
  for (const [x, y] of [[7, 1], [15, 10], [8, 9], [20, 18]]) {
    assert.deepEqual(
      pixel_at(left.bytes, left.width, x, y),
      pixel_at(right.bytes, right.width, right.width - 1 - x, y),
      `pixel ${x},${y} mirrors across handedness`,
    )
  }
})
await test('the built-in shapes are antialiased, legible silhouettes with a white core and dark rim', () => {
  for (const name of ['text', 'wait', 'crosshair', 'move', 'pointer', 'grab', 'help', 'not-allowed', 'nwse-resize']) {
    const shape = BUILTIN_SHAPES[name]
    assert.equal(shape.width, 24, `${name} is 24px wide`)
    assert.equal(shape.height, 24, `${name} is 24px tall`)
    const { edges, opaque } = edge_pixels(shape)
    assert.ok(edges > 0, `${name} has antialiased edge pixels`)
    assert.ok(opaque > 20, `${name} has an opaque body`)
    const hot = (shape.hotspotY * shape.width + shape.hotspotX) * 4
    assert.ok(shape.bytes[hot + 3] > 0, `${name} hotspot lands on painted pixels`)
  }
  const text = BUILTIN_SHAPES.text
  assert.deepEqual(pixel_at(text.bytes, 24, 11, 12), [255, 255, 255, 255], 'the I-beam core is white')
  const core = text.bytes[(12 * 24 + 11) * 4]
  const rim = text.bytes[(12 * 24 + 10) * 4]
  assert.ok(rim < core, 'the I-beam rim is darker than its core')
  assert.equal(alpha_at(text.bytes, 24, 10, 12), 255, 'the rim stays opaque')
  const antialias = text.bytes[(0 * 24 + 9) * 4 + 3]
  assert.ok(antialias > 0 && antialias < 255, 'the serif silhouette fades at its edge')
})
await test('replacing cursor pixels with the same geometry damages its box', () => {
  const state = headless()
  state.input.pointer = { x: 30, y: 30 }
  state.pendingDamage = []
  set_cursor(state, 'crosshair')
  const first = state.pendingDamage.at(-1)
  state.pendingDamage = []
  set_cursor(state, 'move')
  const second = state.pendingDamage.at(-1)
  assert.deepEqual(
    first,
    { drawable: state.screen.root, x: 19, y: 19, width: 24, height: 24 },
    'the first cursor box is damaged',
  )
  assert.deepEqual(second, first, 'a same-geometry cursor image change damages the same box')
  assert.notEqual(state.cursorPixels, BUILTIN_SHAPES.crosshair.bytes, 'the image actually changed')
})
await test('an ARGB picture cursor keeps straight colours and alpha through readback', async () => {
  const state = headless()
  const source = await upload_pixmap(state, 4, 4, 32, [
    0,
    0,
    0,
    0,
    128,
    0,
    0,
    128,
    0,
    0,
    255,
    255,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
  ])
  const image = await cursor_from_pixmaps(state, source, null, null, null, 1, 2)
  assert.ok(image !== null, 'the cursor image is rendered')
  assert.equal(state.cursor.width, 4, 'width follows the source pixmap')
  assert.equal(state.cursor.height, 4, 'height follows the source pixmap')
  assert.deepEqual([state.cursor.hotspotX, state.cursor.hotspotY], [1, 2], 'the hotspot is kept')
  assert.deepEqual(pixel_at(state.cursorPixels, 4, 0, 0), [0, 0, 0, 0], 'the transparent corner stays a hole')
  assert.deepEqual(pixel_at(state.cursorPixels, 4, 1, 0), [255, 0, 0, 128], 'premultiplied blue is straightened')
  assert.deepEqual(pixel_at(state.cursorPixels, 4, 2, 0), [0, 0, 255, 255], 'opaque red keeps its channel order')
  const hardware = await renderer_of(state).readback(state.cursorImage, { x: 0, y: 0, width: 4, height: 4 })
  assert.deepEqual(pixel_at(hardware, 4, 0, 0), [0, 0, 0, 0], 'the plane buffer corner is transparent')
  assert.deepEqual(pixel_at(hardware, 4, 1, 0), [128, 0, 0, 128], 'the plane buffer is premultiplied')
  assert.deepEqual(pixel_at(hardware, 4, 2, 0), [0, 0, 255, 255], 'opaque pixels survive the round trip')
})
await test("Xorg's straight-alpha heuristic keeps un-premultiplied app cursors from clipping", async () => {
  const state = headless()
  const source = await upload_pixmap(state, 2, 1, 32, [255, 255, 255, 0, 0, 0, 200, 100])
  await cursor_from_pixmaps(state, source, null, null, null)
  assert.deepEqual(pixel_at(state.cursorPixels, 2, 0, 0), [0, 0, 0, 0], 'transparent white is a hole')
  assert.deepEqual(
    pixel_at(state.cursorPixels, 2, 1, 0),
    [0, 0, 200, 100],
    'straight colour is not multiplied up to white',
  )
  const hardware = await renderer_of(state).readback(state.cursorImage, { x: 0, y: 0, width: 2, height: 1 })
  assert.deepEqual(pixel_at(hardware, 2, 1, 0), [0, 0, 78, 100], 'the plane buffer premultiplies the straight pixel')
})
await test('a depth-32 mask uses alpha, so opaque black mask pixels stay covered', async () => {
  const state = headless()
  const source = await upload_pixmap(state, 2, 1, 1, [255, 255, 255, 255, 255, 255, 255, 255])
  const mask = await upload_pixmap(state, 2, 1, 32, [0, 0, 0, 255, 0, 0, 0, 0])
  const fore = { red: 0xffff, green: 0, blue: 0 }
  const back = { red: 0, green: 0, blue: 0xffff }
  await cursor_from_pixmaps(state, source, mask, fore, back)
  assert.deepEqual(pixel_at(state.cursorPixels, 2, 0, 0), [0, 0, 255, 255], 'alpha-only black is covered foreground')
  assert.equal(alpha_at(state.cursorPixels, 2, 1, 0), 0, 'transparent mask alpha cuts the hole')
})
await test('a theme picture cursor is captured before its pixmap and picture are freed', async () => {
  const state = headless()
  const source = await upload_pixmap(state, 8, 8, 32, [
    0,
    0,
    0,
    0,
    128,
    0,
    0,
    128,
    0,
    0,
    255,
    255,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
  ])
  const picture = picture_of(state, source)
  const cursor = make_cursor(state, 'picture', picture.id, 2, 3)
  cursor_from_pixmaps(state, picture, null, null, null, 2, 3, cursor)
  drawable_destroy(state, source)
  state.resources.delete(source.id)
  state.resources.delete(picture.id)
  await cursor.snapshot
  state.pointerCursor = cursor.id
  await apply_cursor(state, cursor)
  assert.equal(state.cursor.width, 8, 'the snapshot keeps the theme image width')
  assert.equal(state.cursor.height, 8, 'the snapshot keeps the theme image height')
  assert.deepEqual([state.cursor.hotspotX, state.cursor.hotspotY], [2, 3], 'the theme hotspot survives')
  assert.deepEqual(pixel_at(state.cursorPixels, 8, 1, 0), [255, 0, 0, 128], 'the snapshot keeps the edge colour')
  assert.deepEqual(pixel_at(state.cursorPixels, 8, 2, 0), [0, 0, 255, 255], 'the snapshot keeps the solid colour')
  assert.equal(state.cursor.sourceId, cursor.id, 'the active cursor tracks the cursor resource')
})
