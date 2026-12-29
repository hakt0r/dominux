// resize-expose — resize refreshes the background and reports Expose; unmap,
// destroy and restack expose the windows that become visible underneath.

import { assert, test } from 'test:runner'
import { CORE, CW } from 'rt:x11/server/protocol/opcodes.js'
import { create_state, ROOT_WINDOW } from '../src/server/state.js'
import { install_extensions } from '../src/server/extensions.js'
import { create_client, receive, take_output } from '../src/server/connection.js'
import { drawable_image } from '../src/server/drawables.js'
import { renderer_of } from '../src/server/render_ops.js'
import { i16, request, send, setup_request, u16, u32 } from './wire.js'

const EXPOSURE = 1 << 15
const WINDOW_CLASS_INPUT_OUTPUT = 1

const open = () => {
  const state = create_state({ width: 16, height: 8, config: { noauth: true } })
  state.backend = { headless: true, display: { poll_fds: [] } }
  install_extensions(state)
  const client = create_client(state, 0, 'test')
  receive(state, client, setup_request())
  take_output(client)
  return { state, client }
}

const create_window = (state, client, id, options = {}) => {
  const x = options.x ?? 0
  const y = options.y ?? 0
  const width = options.width ?? 8
  const height = options.height ?? 4
  const mask = (options.background === undefined ? 0 : CW.BackPixel) | (options.exposure === false ? 0 : CW.EventMask)
  const values = [
    ...(options.background === undefined ? [] : u32(options.background)),
    ...(options.exposure === false ? [] : u32(EXPOSURE)),
  ]
  assert.equal(send(state, client, request(CORE.CreateWindow, 0, [
    ...u32(id), ...u32(ROOT_WINDOW), ...i16(x), ...i16(y), ...u16(width), ...u16(height),
    ...u16(0), ...u16(WINDOW_CLASS_INPUT_OUTPUT), ...u32(0), ...u32(mask), ...values,
  ])), null, 'CreateWindow is accepted')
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


const resize = (state, client, id, width, height) =>
  send(state, client, request(CORE.ConfigureWindow, 0, [
    ...u32(id), ...u16(12), 0, 0, ...u32(width), ...u32(height),
  ]))

const readback = async (state, id, width, height) => {
  const renderer = renderer_of(state)
  await renderer.flush({ wait: true })
  return renderer.readback(drawable_image(state, state.resources.get(id)), { x: 0, y: 0, width, height })
}

const white_pixels = (width, height) => {
  const bytes = new Uint8Array(width * height * 4)
  for (let index = 0; index < width * height; index++) bytes.fill(0xff, index * 4, index * 4 + 4)
  return bytes
}

await test('ConfigureWindow shrink emits Expose and refreshes the background', async () => {
  const { state, client } = open()
  const id = client.base | 1
  create_window(state, client, id, { width: 8, height: 6, background: 0x00112233 })
  send(state, client, request(CORE.MapWindow, 0, u32(id)))
  const image = drawable_image(state, state.resources.get(id))
  renderer_of(state).queue({
    kind: 'upload', image, x: 0, y: 0, width: 8, height: 6, stride: 32, bytes: white_pixels(8, 6),
  })
  const shrunk = resize(state, client, id, 4, 3)
  assert.deepEqual(exposures_of(shrunk, id), [{ x: 0, y: 0, width: 4, height: 3 }], 'the new area is exposed')
  const pixels = await readback(state, id, 4, 3)
  assert.deepEqual([...pixels.subarray(0, 4)], [0x33, 0x22, 0x11, 0xff], 'the background is repainted')

  const grown = resize(state, client, id, 6, 5)
  assert.deepEqual(exposures_of(grown, id), [{ x: 0, y: 0, width: 6, height: 5 }], 'growing again exposes again')
  const grown_pixels = await readback(state, id, 6, 5)
  assert.deepEqual([...grown_pixels.subarray(0, 4)], [0x33, 0x22, 0x11, 0xff], 'the refreshed background fills the new size')
})

await test('unmapping a window exposes the sibling underneath', () => {
  const { state, client } = open()
  const bottom = client.base | 1
  const top = client.base | 2
  create_window(state, client, bottom, { width: 8, height: 4 })
  create_window(state, client, top, { x: 2, y: 1, width: 4, height: 2 })
  send(state, client, request(CORE.MapWindow, 0, u32(bottom)))
  send(state, client, request(CORE.MapWindow, 0, u32(top)))
  const output = send(state, client, request(CORE.UnmapWindow, 0, u32(top)))
  assert.deepEqual(exposures_of(output, bottom), [{ x: 2, y: 1, width: 4, height: 2 }], 'the vacated area exposes the lower window')
})

await test('destroying a window exposes the sibling underneath', () => {
  const { state, client } = open()
  const bottom = client.base | 1
  const top = client.base | 2
  create_window(state, client, bottom, { width: 8, height: 4 })
  create_window(state, client, top, { x: 2, y: 1, width: 4, height: 2 })
  send(state, client, request(CORE.MapWindow, 0, u32(bottom)))
  send(state, client, request(CORE.MapWindow, 0, u32(top)))
  const output = send(state, client, request(CORE.DestroyWindow, 0, u32(top)))
  assert.deepEqual(exposures_of(output, bottom), [{ x: 2, y: 1, width: 4, height: 2 }], 'destroying uncovers the lower window')
})

await test('lowering a window exposes the sibling it uncovered', () => {
  const { state, client } = open()
  const bottom = client.base | 1
  const top = client.base | 2
  create_window(state, client, bottom, { width: 8, height: 4 })
  create_window(state, client, top, { x: 2, y: 1, width: 4, height: 2 })
  send(state, client, request(CORE.MapWindow, 0, u32(bottom)))
  send(state, client, request(CORE.MapWindow, 0, u32(top)))
  const output = send(state, client, request(CORE.ConfigureWindow, 0, [
    ...u32(top), ...u16(96), 0, 0, ...u32(bottom), ...u32(1),
  ]))
  assert.deepEqual(exposures_of(output, bottom), [{ x: 2, y: 1, width: 4, height: 2 }], 'restacking exposes the newly visible window')
})
