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
  send(
    state,
    client,
    request(CORE.PutImage, 2, [
      ...u32(pixmapId),
      ...u32(gcId),
      ...u16(2),
      ...u16(2),
      ...u16(0),
      ...u16(0),
      0,
      32,
      ...u16(0),
      ...bytes,
    ]),
  )
  const fore = { red: 0xffff, green: 0, blue: 0 }
  const back = { red: 0, green: 0xffff, blue: 0 }
  send(
    state,
    client,
    request(CORE.CreateCursor, 0, [
      ...u32(cursorId),
      ...u32(pixmapId),
      ...u32(0),
      ...u16(fore.red),
      ...u16(fore.green),
      ...u16(fore.blue),
      ...u16(back.red),
      ...u16(back.green),
      ...u16(back.blue),
      ...u16(1),
      ...u16(0),
    ]),
  )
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
  set_cursor_name(
    ctx,
    reader(Uint8Array.from([...u32(source.id), ...u16(5), ...u16(0), 120, 116, 101, 114, 109, 0, 0, 0])),
  )
  const crosshair = new TextEncoder().encode('crosshair')
  set_cursor_name(
    ctx,
    reader(Uint8Array.from([
      ...u32(target.id),
      ...u16(crosshair.length),
      ...u16(0),
      ...crosshair,
      0,
      0,
      0,
    ])),
  )
  state.pointerCursor = target.id
  state.cursor = { sourceId: target.id, name: 'crosshair' }
  assert.equal(active_cursor_name(state), 'crosshair', 'the destination name is active before the swap')
  assert.equal(
    change_cursor(ctx, reader(Uint8Array.from([...u32(source.id), ...u32(target.id)]))),
    null,
    'ChangeCursor succeeds',
  )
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
    set_cursor_name(
      ctx,
      reader(Uint8Array.from([
        ...u32(id),
        ...u16(encoded.length),
        ...u16(0),
        ...encoded,
        ...new Array((4 - (encoded.length % 4)) % 4).fill(0),
      ])),
    )
  }
  named(source.id, 'watch')
  named(first.id, 'left_ptr')
  named(second.id, 'left_ptr')
  const body = new TextEncoder().encode('left_ptr')
  assert.equal(
    change_cursor_by_name(
      ctx,
      reader(Uint8Array.from([
        ...u32(source.id),
        ...u16(body.length),
        ...u16(0),
        ...body,
        0,
        0,
        0,
      ])),
    ),
    null,
    'ChangeCursorByName succeeds',
  )
  assert.equal(first.sourceChar, 150, 'the first named cursor takes the source image')
  assert.equal(second.sourceChar, 150, 'the second named cursor takes the source image')
  assert.equal(active_cursor_name(state), '', 'no active cursor stays active with an empty name')
  const unrelated = make_cursor(state, 'glyph', 0, 0, 0, { sourceChar: 60 })
  assert.equal(
    active_cursor_name({ ...state, cursor: { sourceId: unrelated.id } }),
    '',
    'unnamed cursors are untouched',
  )
  assert.equal(
    change_cursor_by_name(
      ctx,
      reader(Uint8Array.from([
        ...u32(unrelated.id),
        ...u16(6),
        ...u16(0),
        ...new TextEncoder().encode('nope!!'),
        0,
        0,
      ])),
    ),
    null,
    'an unknown name is a no-op',
  )
  assert.equal(
    active_cursor_name({ ...state, cursor: { sourceId: unrelated.id } }),
    '',
    'an unknown name does not rename',
  )
})
