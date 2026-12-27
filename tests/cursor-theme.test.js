// cursor-theme — themed and app cursors are snapshotted at creation, keep
// straight BGRA for XFixes and premultiplied BGRA for the plane, and the
// built-in shapes are antialiased with Xorg's left/right pointer handedness.

import { test, assert } from 'test:runner'
import { set_cursor, cursor_from_pixmaps } from '../src/backend/cursor.js'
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

const headless = () => {
  const state = create_state({ width: 64, height: 64 })
  state.backend = { headless: true, display: { poll_fds: [] } }
  state.input.pointer = { x: 20, y: 20 }
  return state
}

let next_pixmap = 0x640000
let next_picture = 0x650000
let next_cursor = 0x660000

const pixel_at = (bytes, width, x, y) => [...bytes.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)]
const alpha_at = (bytes, width, x, y) => bytes[(y * width + x) * 4 + 3]

const upload_pixmap = async (state, width, height, depth, bytes) => {
  const record = { type: 'pixmap', id: next_pixmap++, width, height, depth, attributes: {}, children: [] }
  state.resources.set(record.id, record)
  await renderer_of(state).upload(drawable_image(state, record), {
    x: 0, y: 0, width, height, stride: width * 4, bytes: Uint8Array.from(bytes),
  })
  return record
}

const picture_of = (state, pixmap) => {
  const record = {
    type: 'picture', id: next_picture++, drawable: pixmap.id, drawableRecord: pixmap,
    depth: pixmap.depth, width: pixmap.width, height: pixmap.height, format: 4, values: {},
  }
  state.resources.set(record.id, record)
  return record
}

const make_cursor = (state, kind, source, x, y, extra = {}) => {
  const record = { type: 'cursor', kind, id: next_cursor++, owner: 1, source, x, y, ...extra }
  state.resources.set(record.id, record)
  return record
}

const ctx_of = (state) => ({
  state,
  client: { id: 1 },
  res: (id, type) => {
    const record = state.resources.get(id) ?? null
    return record !== null && record.type === type ? record : null
  },
  error: (code, value) => ({ error: code, value }),
  reply: (depth, write) => ({ depth, write }),
  atom: (name) => name.length,
})

const edge_pixels = (shape) => {
  let edges = 0
  let opaque = 0
  for (let index = 3; index < shape.bytes.length; index += 4) {
    const alpha = shape.bytes[index]
    if (alpha > 0 && alpha < 255) edges++
    if (alpha === 255) opaque++
  }
  return { edges, opaque }
}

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
    assert.deepEqual(pixel_at(left.bytes, left.width, x, y),
      pixel_at(right.bytes, right.width, right.width - 1 - x, y), `pixel ${x},${y} mirrors across handedness`)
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
  assert.deepEqual(first, { drawable: state.screen.root, x: 19, y: 19, width: 24, height: 24 },
    'the first cursor box is damaged')
  assert.deepEqual(second, first, 'a same-geometry cursor image change damages the same box')
  assert.notEqual(state.cursorPixels, BUILTIN_SHAPES.crosshair.bytes, 'the image actually changed')
})

await test('an ARGB picture cursor keeps straight colours and alpha through readback', async () => {
  const state = headless()
  const source = await upload_pixmap(state, 4, 4, 32, [
    0, 0, 0, 0, 128, 0, 0, 128, 0, 0, 255, 255, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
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
  assert.deepEqual(pixel_at(state.cursorPixels, 2, 1, 0), [0, 0, 200, 100],
    'straight colour is not multiplied up to white')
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
    0, 0, 0, 0, 128, 0, 0, 128, 0, 0, 255, 255, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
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

await test('core CreateCursor snapshots an ARGB pixmap cursor before FreePixmap', async () => {
  const { state, client } = open_client()
  state.backend = { headless: true, display: { poll_fds: [] } }
  state.input.pointer = { x: 12, y: 12 }
  const root = state.screen.root
  const pixmapId = client.base | 0x90
  const gcId = client.base | 0x91
  const cursorId = client.base | 0x92
  const bytes = [0, 0, 0, 0, 128, 0, 0, 128, 0, 0, 255, 255, 0, 0, 0, 0]
  send(state, client, request(CORE.CreatePixmap, 32, [...u32(pixmapId), ...u32(root), ...u16(2), ...u16(2)]))
  send(state, client, request(CORE.CreateGC, 0, [...u32(gcId), ...u32(pixmapId), ...u32(0)]))
  send(state, client, request(CORE.PutImage, 2, [
    ...u32(pixmapId), ...u32(gcId), ...u16(2), ...u16(2), ...u16(0), ...u16(0), 0, 32, ...u16(0), ...bytes,
  ]))
  const fore = { red: 0xffff, green: 0, blue: 0 }
  const back = { red: 0, green: 0xffff, blue: 0 }
  send(state, client, request(CORE.CreateCursor, 0, [
    ...u32(cursorId), ...u32(pixmapId), ...u32(0),
    ...u16(fore.red), ...u16(fore.green), ...u16(fore.blue),
    ...u16(back.red), ...u16(back.green), ...u16(back.blue), ...u16(1), ...u16(0),
  ]))
  send(state, client, request(CORE.FreePixmap, 0, u32(pixmapId)))
  const cursor = state.resources.get(cursorId)
  await cursor.snapshot
  state.pointerCursor = cursorId
  await apply_cursor(state, cursor)
  assert.equal(state.cursor.width, 2, 'the width is captured at creation')
  assert.equal(state.cursor.height, 2, 'the height is captured at creation')
  assert.deepEqual([state.cursor.hotspotX, state.cursor.hotspotY], [1, 0], 'the cursor hotspot is honoured')
  assert.deepEqual(pixel_at(state.cursorPixels, 2, 0, 0), [0, 0, 0, 0], 'the transparent corner stays a hole')
  assert.deepEqual(pixel_at(state.cursorPixels, 2, 1, 0), [255, 0, 0, 128], 'the edge is straightened')
  assert.deepEqual(pixel_at(state.cursorPixels, 2, 0, 1), [0, 0, 255, 255], 'the solid pixel keeps its colour')
  assert.equal(state.resources.has(pixmapId), false, 'the source pixmap was freed before activation')
})

await test('core cursor glyphs map the X cursorfont shapes, handedness included', async () => {
  const state = headless()
  const cases = [
    [68, 'default', 32, 7, 1],
    [94, 'right_ptr', 32, 24, 1],
    [152, 'text', 24, 11, 12],
    [150, 'wait', 24, 11, 11],
    [34, 'crosshair', 24, 11, 11],
    [52, 'move', 24, 11, 11],
    [60, 'pointer', 24, 10, 4],
    [92, 'help', 24, 2, 2],
    [108, 'ew-resize', 24, 11, 11],
    [130, 'crosshair', 24, 11, 11],
    [134, 'nw-resize', 24, 4, 4],
  ]
  let id = 0x670000
  for (const [code, name, width, hotspotX, hotspotY] of cases) {
    const cursor = { type: 'cursor', kind: 'glyph', id: id++, sourceChar: code }
    await apply_cursor(state, cursor)
    assert.equal(state.cursor.name, name, `glyph ${code} maps to ${name}`)
    assert.equal(state.cursor.width, width, `glyph ${code} keeps its shape width`)
    assert.equal(state.cursor.hotspotX, hotspotX, `glyph ${code} hotspot x`)
    assert.equal(state.cursor.hotspotY, hotspotY, `glyph ${code} hotspot y`)
  }
})

await test('XFixes ChangeCursor copies the source image and name into the destination', async () => {
  const state = headless()
  const source = make_cursor(state, 'glyph', 0, 0, 0, { sourceChar: 152 })
  const target = make_cursor(state, 'glyph', 0, 0, 0, { sourceChar: 34 })
  const ctx = ctx_of(state)
  set_cursor_name(ctx, reader(Uint8Array.from([...u32(source.id), ...u16(5), ...u16(0), 120, 116, 101, 114, 109, 0, 0, 0])))
  const crosshair = new TextEncoder().encode('crosshair')
  set_cursor_name(ctx, reader(Uint8Array.from([
    ...u32(target.id), ...u16(crosshair.length), ...u16(0), ...crosshair, 0, 0, 0,
  ])))
  state.pointerCursor = target.id
  state.cursor = { sourceId: target.id, name: 'crosshair' }
  assert.equal(active_cursor_name(state), 'crosshair', 'the destination name is active before the swap')
  assert.equal(change_cursor(ctx, reader(Uint8Array.from([...u32(source.id), ...u32(target.id)]))), null, 'ChangeCursor succeeds')
  assert.equal(target.sourceChar, 152, 'the destination takes the source glyph')
  assert.equal(active_cursor_name(state), 'xterm', 'the destination takes the source name')
  assert.equal(state.cursor.name, 'text', 'the active cursor refreshes to the swapped image')
  const reply = get_cursor_name(ctx, reader(Uint8Array.from(u32(target.id))))
  assert.equal(reply.depth, 0, 'GetCursorName replies in place')
})

await test('XFixes ChangeCursorByName replaces cursors whose name matches, not the source name', async () => {
  const state = headless()
  const source = make_cursor(state, 'glyph', 0, 0, 0, { sourceChar: 150 })
  const first = make_cursor(state, 'glyph', 0, 0, 0, { sourceChar: 34 })
  const second = make_cursor(state, 'glyph', 0, 0, 0, { sourceChar: 152 })
  const ctx = ctx_of(state)
  const named = (id, name) => {
    const encoded = new TextEncoder().encode(name)
    set_cursor_name(ctx, reader(Uint8Array.from([
      ...u32(id), ...u16(encoded.length), ...u16(0), ...encoded,
      ...new Array((4 - (encoded.length % 4)) % 4).fill(0),
    ])))
  }
  named(source.id, 'watch')
  named(first.id, 'left_ptr')
  named(second.id, 'left_ptr')
  const body = new TextEncoder().encode('left_ptr')
  assert.equal(change_cursor_by_name(ctx, reader(Uint8Array.from([
    ...u32(source.id), ...u16(body.length), ...u16(0), ...body, 0, 0, 0,
  ]))), null, 'ChangeCursorByName succeeds')
  assert.equal(first.sourceChar, 150, 'the first named cursor takes the source image')
  assert.equal(second.sourceChar, 150, 'the second named cursor takes the source image')
  assert.equal(active_cursor_name(state), '', 'no active cursor stays active with an empty name')
  const unrelated = make_cursor(state, 'glyph', 0, 0, 0, { sourceChar: 60 })
  assert.equal(active_cursor_name({ ...state, cursor: { sourceId: unrelated.id } }), '', 'unnamed cursors are untouched')
  assert.equal(change_cursor_by_name(ctx, reader(Uint8Array.from([
    ...u32(unrelated.id), ...u16(6), ...u16(0), ...new TextEncoder().encode('nope!!'), 0, 0,
  ]))), null, 'an unknown name is a no-op')
  assert.equal(active_cursor_name({ ...state, cursor: { sourceId: unrelated.id } }), '', 'an unknown name does not rename')
})
