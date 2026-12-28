// copy-expose — a copy with graphics-exposures on always answers the requester:
// NoExpose when the source covers the whole area, GraphicsExpose for the rest.

import { assert, test } from 'test:runner'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { ROOT_WINDOW } from '../src/server/state.js'
import { i16, open_client, request, send, u16, u32 } from './wire.js'

const GRAPHICS_EXPOSE = 13
const NO_EXPOSE = 14
const INPUT_OUTPUT = 1

const create_window = (state, client, id, width, height) =>
  send(
    state,
    client,
    request(CORE.CreateWindow, 0, [
      ...u32(id),
      ...u32(ROOT_WINDOW),
      ...i16(0),
      ...i16(0),
      ...u16(width),
      ...u16(height),
      ...u16(0),
      ...u16(INPUT_OUTPUT),
      ...u32(0),
      ...u32(0),
    ]),
  )

const create_gc = (state, client, id, window, values = 0, mask = 0) =>
  send(
    state,
    client,
    request(CORE.CreateGC, 0, [...u32(id), ...u32(window), ...u32(mask), ...(mask === 0 ? [] : u32(values))]),
  )

const copy_area = (state, client, window, gc, from, to, size) =>
  send(
    state,
    client,
    request(CORE.CopyArea, 0, [
      ...u32(window),
      ...u32(window),
      ...u32(gc),
      ...i16(from.x),
      ...i16(from.y),
      ...i16(to.x),
      ...i16(to.y),
      ...u16(size.width),
      ...u16(size.height),
    ]),
  )

const events_of = (output) => {
  if (output === null) return []
  const view = new DataView(output.bytes.buffer, output.bytes.byteOffset, output.bytes.byteLength)
  const found = []
  for (let offset = 0; offset + 32 <= output.bytes.length; offset += 32) {
    const type = output.bytes[offset]
    if (type === NO_EXPOSE) {
      found.push({
        type,
        drawable: view.getUint32(offset + 4, true),
        minor: view.getUint16(offset + 8, true),
        major: view.getUint8(offset + 10),
      })
      continue
    }
    if (type !== GRAPHICS_EXPOSE) continue
    found.push({
      type,
      drawable: view.getUint32(offset + 4, true),
      x: view.getInt16(offset + 8, true),
      y: view.getInt16(offset + 10, true),
      width: view.getUint16(offset + 12, true),
      height: view.getUint16(offset + 14, true),
      minor: view.getUint16(offset + 16, true),
      count: view.getUint16(offset + 18, true),
      major: view.getUint8(offset + 20),
    })
  }
  return found
}

const setup = () => {
  const { state, client } = open_client()
  const window = client.base | 1
  const gc = client.base | 2
  create_window(state, client, window, 100, 60)
  create_gc(state, client, gc, window)
  return { state, client, window, gc }
}

await test('a copy fully inside the source answers NoExpose', () => {
  const { state, client, window, gc } = setup()
  const events = events_of(
    copy_area(state, client, window, gc, { x: 0, y: 0 }, { x: 0, y: 0 }, { width: 40, height: 20 }),
  )
  assert.deepEqual(events, [{ type: NO_EXPOSE, drawable: window, minor: 0, major: CORE.CopyArea }])
})

await test('a copy past the source edge exposes exactly the uncovered band', () => {
  const { state, client, window, gc } = setup()
  const events = events_of(
    copy_area(state, client, window, gc, { x: -10, y: 0 }, { x: 0, y: 0 }, { width: 30, height: 20 }),
  )
  assert.deepEqual(events, [{
    type: GRAPHICS_EXPOSE,
    drawable: window,
    x: 0,
    y: 0,
    width: 10,
    height: 20,
    minor: 0,
    count: 0,
    major: CORE.CopyArea,
  }])
})

await test('a copy falling entirely outside the source exposes the whole destination', () => {
  const { state, client, window, gc } = setup()
  const events = events_of(
    copy_area(state, client, window, gc, { x: 200, y: 200 }, { x: 5, y: 5 }, { width: 10, height: 10 }),
  )
  assert.deepEqual(events, [{
    type: GRAPHICS_EXPOSE,
    drawable: window,
    x: 5,
    y: 5,
    width: 10,
    height: 10,
    minor: 0,
    count: 0,
    major: CORE.CopyArea,
  }])
})

await test('graphics-exposures off means the copy answers nothing', () => {
  const { state, client, window } = setup()
  const gc = client.base | 3
  create_gc(state, client, gc, window, 0, 1 << 16)
  assert.deepEqual(
    events_of(copy_area(state, client, window, gc, { x: -10, y: 0 }, { x: 0, y: 0 }, { width: 30, height: 20 })),
    [],
  )
})
