// launcher-surface — the launcher's steady-state frame must go through the
// shared DRI3/Present canvas. A fake connection and a fake canvas record the
// order of the GPU upload, the Present and the map request; no PutImage packet
// may be produced.

import { test, assert } from 'test:runner'
import { open_surface } from '../src/launcher/surface.js'

const MAP_WINDOW = 8
const PUT_IMAGE = 72

const fake_connection = (order, sent) => ({
  root: 0x100,
  id_base: 0x200000,
  depth: 24,
  screen: { width: 1920, height: 1080 },
  max_request: 65535,
  async send(packet) {
    order.push('x11')
    sent.push(packet)
    return packet.length
  },
  async roundtrip() {
    const reply = new Uint8Array(32)
    reply[1] = 1
    return reply
  },
  async pump() {
    return []
  },
  async close() {
    order.push('close')
  },
  alive: () => true,
})

const fake_frames = (order, painted) => ({
  async warm() {
    return null
  },
  async present(frame) {
    order.push('gpu')
    painted.push(frame)
    return true
  },
  async close() {
    order.push('canvas-close')
  },
})

const open = async ({ visible = false } = {}) => {
  const order = []
  const sent = []
  const painted = []
  const connection = fake_connection(order, sent)
  const surface = await open_surface({
    socket: ':1',
    width: 760,
    height: 400,
    visible,
    shim: {},
    connect_of: async () => connection,
    frames: fake_frames(order, painted),
  })
  return { surface, order, sent, painted, connection }
}

test('a presented frame uploads through the GPU canvas and then maps', async () => {
  const { surface, order, sent, painted } = await open()
  order.length = 0
  sent.length = 0
  const frame = new Uint8Array(760 * 400 * 4)
  assert.equal(await surface.present(frame, { map: true }), true)
  assert.deepEqual(order, ['gpu', 'x11'])
  assert.equal(painted.length, 1)
  assert.equal(painted[0].bytes, frame)
  assert.equal(painted[0].window, 0x200001)
  assert.equal(painted[0].depth, 24)
  assert.equal(painted[0].width, 760)
  assert.equal(painted[0].height, 400)
  assert.equal(painted[0].stride, 760 * 4)
  assert.equal(sent.length, 1)
  assert.equal(sent[0][0], MAP_WINDOW)
})

test('the steady-state path never emits a PutImage request', async () => {
  const { surface, sent } = await open()
  sent.length = 0
  await surface.present(new Uint8Array(760 * 400 * 4))
  await surface.present(new Uint8Array(760 * 400 * 4), { unmap: true })
  assert.equal(sent.some((packet) => packet[0] === PUT_IMAGE), false)
  assert.equal(sent.length, 1)
  assert.equal(sent[0][0], 10)
})

test('a hidden resident surface is not mapped at creation', async () => {
  const { sent } = await open()
  assert.equal(sent[0][0], 1)
  assert.equal(sent.some((packet) => packet[0] === MAP_WINDOW), false)
})

test('closing closes the canvas before the X connection', async () => {
  const { surface, order } = await open()
  order.length = 0
  await surface.close()
  assert.deepEqual(order, ['canvas-close', 'close'])
})
