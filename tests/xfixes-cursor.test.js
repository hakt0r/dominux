// xfixes-cursor — GetCursorImage/GetCursorImageAndName return the live backend
// cursor pixels, hotspot, name and a serial that moves on each cursor load.

import { assert, test } from 'test:runner'
import { set_cursor } from '../src/backend/cursor.js'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { XFIXES } from 'rt:x11/server/protocol/xfixes.js'
import { named_body, open_client, request, send } from './wire.js'

const frame = () => {
  const opened = open_client()
  opened.state.backend = { headless: true, display: { poll_fds: [] } }
  const xfixes = send(opened.state, opened.client, request(CORE.QueryExtension, 0, named_body('XFIXES'))).bytes[9]
  return { ...opened, xfixes }
}

const view_of = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const expected_argb = (pixels, offset) => {
  const b = pixels[offset]
  const g = pixels[offset + 1]
  const r = pixels[offset + 2]
  const a = pixels[offset + 3]
  const scale = (value) => Math.floor((a * value) / 255)
  return ((a << 24) | (scale(r) << 16) | (scale(g) << 8) | scale(b)) >>> 0
}

await test('GetCursorImage captures the backend cursor pixels and hotspot', () => {
  const { state, client, xfixes } = frame()
  set_cursor(state, 'default')
  const bytes = send(state, client, request(xfixes, XFIXES.GetCursorImage)).bytes
  const view = view_of(bytes)
  assert.equal(bytes.length, 32 + 32 * 32 * 4, '32x32 sprite payload')
  assert.equal(view.getUint16(12, true), 32, 'width')
  assert.equal(view.getUint16(14, true), 32, 'height')
  assert.equal(view.getUint16(16, true), state.cursor.hotspotX, 'xhot')
  assert.equal(view.getUint16(18, true), state.cursor.hotspotY, 'yhot')
  const serial = view.getUint32(20, true)
  assert.ok(serial > 0, 'a serial is assigned')
  for (const index of [0, 1 * 32 + 24, 10 * 32 + 16, 1023]) {
    assert.equal(
      view.getUint32(32 + index * 4, true),
      expected_argb(state.cursorPixels, index * 4),
      `pixel ${index} matches the backend cursor`,
    )
  }
})

await test('changing the cursor bumps the serial and resizes the image', () => {
  const { state, client, xfixes } = frame()
  set_cursor(state, 'default')
  const first = view_of(send(state, client, request(xfixes, XFIXES.GetCursorImage)).bytes)
  const serial = first.getUint32(20, true)
  set_cursor(state, 'text')
  const second = view_of(send(state, client, request(xfixes, XFIXES.GetCursorImage)).bytes)
  assert.equal(second.getUint32(20, true), serial + 1, 'the serial advances on load')
  assert.equal(second.getUint16(12, true), 24, 'the I-beam is 24x24')
  assert.equal(second.getUint16(14, true), 24, 'the I-beam is 24x24')
})

await test('GetCursorImageAndName reports the active cursor name', () => {
  const { state, client, xfixes } = frame()
  set_cursor(state, 'text')
  const bytes = send(state, client, request(xfixes, XFIXES.GetCursorImageAndName)).bytes
  const view = view_of(bytes)
  assert.equal(view.getUint16(12, true), 24, 'width')
  assert.equal(view.getUint16(28, true), 4, 'name length')
  const name_at = 32 + 24 * 24 * 4
  assert.equal(new TextDecoder().decode(bytes.subarray(name_at, name_at + 4)), 'text')
})
