// expose — a mapped window only reports expose over its visible region.

import { assert, test } from 'test:runner'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { ROOT_WINDOW } from '../src/server/state.js'
import { open_client, request, send, u16, u32 } from './wire.js'

const EXPOSURE = 1 << 15
const EVENT_MASK = 0x800
const WINDOW_CLASS_INPUT_OUTPUT = 1

const create_window = (state, client, id, parent, width, height, eventMask) => {
  const values = eventMask === 0 ? [] : [...u32(eventMask)]
  return send(
    state,
    client,
    request(CORE.CreateWindow, 0, [
      ...u32(id),
      ...u32(parent),
      ...u16(0),
      ...u16(0),
      ...u16(width),
      ...u16(height),
      ...u16(0),
      ...u16(WINDOW_CLASS_INPUT_OUTPUT),
      ...u32(0),
      ...u32(eventMask === 0 ? 0 : EVENT_MASK),
      ...values,
    ]),
  )
}

const exposures_of = (output, window) => {
  if (output === null) return []
  const view = new DataView(output.bytes.buffer, output.bytes.byteOffset, output.bytes.byteLength)
  const found = []
  for (let offset = 0; offset + 32 <= output.bytes.length; offset += 32) {
    if (output.bytes[offset] !== 12 || view.getUint32(offset + 4, true) !== window) continue
    found.push({
      x: view.getInt16(offset + 8, true),
      y: view.getInt16(offset + 10, true),
      width: view.getUint16(offset + 12, true),
      height: view.getUint16(offset + 14, true),
    })
  }
  return found
}

await test('mapping a window exposes only the area its mapped children leave visible', () => {
  const { state, client } = open_client()
  const shown = client.base | 1
  const covered = client.base | 2
  const partial = client.base | 3
  const half = client.base | 4
  const hidden = client.base | 5

  create_window(state, client, covered, ROOT_WINDOW, 100, 50, EXPOSURE)
  create_window(state, client, hidden, covered, 100, 50, 0)
  create_window(state, client, partial, ROOT_WINDOW, 100, 50, EXPOSURE)
  create_window(state, client, half, partial, 50, 50, 0)

  send(state, client, request(CORE.MapWindow, 0, u32(hidden)))
  assert.deepEqual(
    exposures_of(send(state, client, request(CORE.MapWindow, 0, u32(covered))), covered),
    [],
    'a window fully covered by a mapped child reports no expose',
  )

  send(state, client, request(CORE.MapWindow, 0, u32(half)))
  assert.deepEqual(exposures_of(send(state, client, request(CORE.MapWindow, 0, u32(partial))), partial), [{
    x: 50,
    y: 0,
    width: 50,
    height: 50,
  }], 'the covered half is clipped out of the expose region')

  create_window(state, client, shown, ROOT_WINDOW, 10, 10, EXPOSURE)
  assert.deepEqual(exposures_of(send(state, client, request(CORE.MapWindow, 0, u32(shown))), shown), [{
    x: 0,
    y: 0,
    width: 10,
    height: 10,
  }], 'an uncovered window still receives its full expose')
})
