// present-readback — a GetImage reply carries the presented window content in
// one packet, without building and copying the pixel body through a growable
// writer.

import { assert, test } from 'test:runner'
import { create_state } from '../src/server/state.js'
import { create_client, take_output } from '../src/server/connection.js'
import { flush_readbacks, queue_readback } from '../src/server/render_ops.js'

const view_of = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const make_state = (renderer) => {
  const state = create_state({ width: 8, height: 8, config: { noauth: true } })
  state.backend = { headless: false, display: { poll_fds: [] }, renderer }
  state.clients = []
  return state
}

const fake_renderer = (pixels, seen = {}) => ({
  software: true,
  image: (width, height) => {
    seen.images = (seen.images ?? 0) + 1
    return { handle: 'window', width, height }
  },
  readback: (image, area) => {
    seen.image = image
    seen.area = area
    return pixels
  },
})

const window_record = (overrides = {}) => ({
  type: 'window',
  id: 0x400001,
  width: 4,
  height: 2,
  depth: 24,
  visual: 0x21,
  ...overrides,
})

const pattern = () => {
  const pixels = new Uint8Array(4 * 2 * 4)
  for (let index = 0; index < pixels.length; index++) pixels[index] = index
  return pixels
}

await test('a GetImage reply is a single exact-size packet with the pixel body', async () => {
  const pixels = pattern()
  const seen = {}
  const state = make_state(fake_renderer(pixels, seen))
  const client = create_client(state, 0, 'test')
  queue_readback(state, {
    client,
    seq: 7,
    drawable: window_record(),
    format: 2,
    x: 0,
    y: 0,
    width: 4,
    height: 2,
    depth: 24,
  })
  assert.equal(await flush_readbacks(state), 1, 'the readback is delivered')
  const output = take_output(client)
  assert.equal(output.bytes.length, 32 + pixels.length, 'header plus pixels')
  const view = view_of(output.bytes)
  assert.equal(view.getUint8(0), 1, 'packet type Reply')
  assert.equal(view.getUint8(1), 24, 'depth byte')
  assert.equal(view.getUint16(2, true), 7, 'sequence')
  assert.equal(view.getUint32(4, true), pixels.length >> 2, 'length in words after the 32-byte slot')
  assert.equal(view.getUint32(8, true), 0x21, 'visual')
  assert.deepEqual([...output.bytes.subarray(32)], [...pixels], 'pixel bytes are unchanged')
})

await test('a GetImage of a presented window reads the presented source image', async () => {
  const pixels = pattern()
  const seen = {}
  const source = { handle: 'presented-source', width: 4, height: 2 }
  const record = window_record({ presentSource: { pixmap: { id: 9 }, image: source, width: 4, height: 2 } })
  const state = make_state(fake_renderer(pixels, seen))
  const client = create_client(state, 0, 'test')
  queue_readback(state, { client, seq: 9, drawable: record, format: 2, x: 0, y: 0, width: 4, height: 2, depth: 24 })
  assert.equal(await flush_readbacks(state), 1)
  assert.equal(seen.image, source, 'the readback used the GPU-presented source')
  assert.equal(seen.images ?? 0, 0, 'no blank window image was allocated')
  const output = take_output(client)
  assert.deepEqual([...output.bytes.subarray(32)], [...pixels])
})

await test('an XYBitmap GetImage packs bits and keeps the reply aligned', async () => {
  const pixels = new Uint8Array(4 * 2 * 4)
  pixels[0] = 0xff
  pixels[1] = 0xff
  pixels[2] = 0xff
  const last = (1 * 4 + 3) * 4
  pixels[last] = 1
  pixels[last + 1] = 1
  pixels[last + 2] = 1
  const seen = {}
  const state = make_state(fake_renderer(pixels, seen))
  const client = create_client(state, 0, 'test')
  queue_readback(state, {
    client,
    seq: 3,
    drawable: window_record(),
    format: 1,
    x: 0,
    y: 0,
    width: 4,
    height: 2,
    depth: 1,
  })
  assert.equal(await flush_readbacks(state), 1)
  const output = take_output(client)
  const view = view_of(output.bytes)
  assert.equal(view.getUint8(1), 1, 'bitmap depth')
  assert.equal(view.getUint32(4, true), 2, 'two 4-byte bitmap rows')
  assert.deepEqual([...output.bytes.subarray(32)], [0x01, 0, 0, 0, 0x08, 0, 0, 0])
})
