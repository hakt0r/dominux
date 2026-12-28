// cursor-refresh — XFixes ChangeCursor force-refreshes the active cursor even
// when the replacement shares its pixels, advancing the serial without a new
// upload/readback.

import { assert, test } from 'test:runner'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { apply_cursor, refresh_cursor } from 'rt:x11/server/core/cursor.js'
import { change_cursor } from '../../../js/rt/x11/server/ext/xfixes-cursor.js'
import { reader } from 'rt:x11/server/protocol/reader.js'
import { renderer_of } from '../src/server/render_ops.js'
import { open_client, request, send, u16, u32 } from './wire.js'

const setup = () => {
  const opened = open_client()
  opened.state.backend = { headless: true, display: { poll_fds: [] } }
  opened.state.input.pointer = { x: 20, y: 20 }
  return opened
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

const pixels = [0, 0, 255, 255, 0, 0, 255, 255]

const pixmap_cursor = (state, client, pixmap, gc, cursor, hotspot_x) => {
  const root = state.screen.root
  send(state, client, request(CORE.CreatePixmap, 32, [...u32(pixmap), ...u32(root), ...u16(2), ...u16(1)]))
  send(state, client, request(CORE.CreateGC, 0, [...u32(gc), ...u32(pixmap), ...u32(0)]))
  send(
    state,
    client,
    request(CORE.PutImage, 2, [
      ...u32(pixmap),
      ...u32(gc),
      ...u16(2),
      ...u16(1),
      ...u16(0),
      ...u16(0),
      0,
      32,
      ...u16(0),
      ...pixels,
    ]),
  )
  const fore = { red: 0xffff, green: 0, blue: 0 }
  const back = { red: 0, green: 0, blue: 0xffff }
  send(
    state,
    client,
    request(CORE.CreateCursor, 0, [
      ...u32(cursor),
      ...u32(pixmap),
      ...u32(0),
      ...u16(fore.red),
      ...u16(fore.green),
      ...u16(fore.blue),
      ...u16(back.red),
      ...u16(back.green),
      ...u16(back.blue),
      ...u16(hotspot_x),
      ...u16(0),
    ]),
  )
}

const two_cursors = async () => {
  const opened = setup()
  const { state, client } = opened
  const base = client.base
  const ids = {
    pm_a: base | 0x80,
    pm_b: base | 0x81,
    gc_a: base | 0x82,
    gc_b: base | 0x83,
    cursor_a: base | 0x84,
    cursor_b: base | 0x85,
  }
  pixmap_cursor(state, client, ids.pm_a, ids.gc_a, ids.cursor_a, 1)
  pixmap_cursor(state, client, ids.pm_b, ids.gc_b, ids.cursor_b, 0)
  const a = state.resources.get(ids.cursor_a)
  const b = state.resources.get(ids.cursor_b)
  await Promise.all([a.snapshot, b.snapshot])
  state.pointerCursor = a.id
  await apply_cursor(state, a, true)
  return { ...opened, ids, a, b }
}

await test('XFixes ChangeCursor advances the serial on an identical-pixel replacement', async () => {
  const { state, ids, a, b } = await two_cursors()
  const ctx = ctx_of(state)
  const renderer = renderer_of(state)
  let allocations = 0
  const allocate = renderer.image.bind(renderer)
  renderer.image = (width, height, format) => {
    allocations += 1
    return allocate(width, height, format)
  }
  assert.equal(change_cursor(ctx, reader(Uint8Array.from([...u32(a.id), ...u32(b.id)]))), null)
  await Promise.resolve(b.snapshot)
  const serial = state.cursorSerial
  const handle = state.cursorImage
  state.pointerCursor = b.id
  b.version = (b.version ?? 0) + 1
  const started = Date.now()
  await apply_cursor(state, b, true)
  const elapsed = Date.now() - started
  assert.deepEqual([...state.cursorPixels], pixels, 'the destination shows the source pixels')
  assert.ok(state.cursorSerial > serial, 'the refresh advances the cursor serial')
  assert.equal(state.cursorImage, handle, 'the cached image handle is reused')
  assert.equal(allocations, 0, 'no new renderer image is allocated for identical pixels')
  assert.ok(elapsed < 250, `the refresh completes promptly (${elapsed}ms)`)
})

await test('refresh_cursor on the active cursor keeps it selected and prompt', async () => {
  const { state, ids, a } = await two_cursors()
  const ctx = ctx_of(state)
  change_cursor(ctx, reader(Uint8Array.from([...u32(a.id), ...u32(ids.cursor_b)])))
  const b = state.resources.get(ids.cursor_b)
  b.version = (b.version ?? 0) + 1
  state.pointerCursor = b.id
  await apply_cursor(state, b, true)
  const serial = state.cursorSerial
  const started = Date.now()
  await refresh_cursor(state, b.id)
  assert.equal(state.cursor.sourceId, b.id, 'the refreshed cursor stays active')
  assert.ok(state.cursorSerial >= serial, 'the serial remains assigned')
  assert.ok(Date.now() - started < 250, 'the force refresh is prompt')
})
