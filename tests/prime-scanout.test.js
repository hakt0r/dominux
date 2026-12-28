// prime-scanout — the prime path composes straight into a linear export buffer,
// so a frame may only land in a buffer the CRTC is not showing, is not about to
// show, and does not already hold a prepared frame. Three exports keep one such
// buffer free while a flip is in flight; each buffer also carries the damage it
// missed while it was off screen.

import { assert, test } from 'test:runner'
import { create_state } from '../src/server/state.js'
import { compose_and_present, free_export } from '../src/backend/compositor.js'
import { present_lead } from '../src/server/present.js'

const image = (id, width = 16, height = 8) => ({ id, width, height, handle: id })
const rect = (x, y, width, height) => ({ x, y, width, height })

const recording_renderer = (calls) => ({
  image: (width, height) => {
    calls.images += 1
    return image(`image-${calls.images}`, width, height)
  },
  free_image: () => {},
  queue: (op) => calls.ops.push(op),
  flush: () => null,
})

const setup = (width = 16, height = 8, count = 3) => {
  const state = create_state({ width, height })
  const calls = { images: 0, ops: [] }
  const exports = Array.from({ length: count }, (_, index) => image(`export-${index}`))
  state.backend = {
    renderer: recording_renderer(calls),
    scanoutImage: image('scanout'),
    exportImages: exports,
    exportFbs: exports.map((_, index) => 10 + index),
    primeFront: 0,
    primeBack: 0,
    primeFlipTo: null,
    primeStaged: null,
    primeMissed: exports.map(() => []),
    presentScanout: () => null,
  }
  return { state, calls, exports }
}

const covers = (op, box) =>
  op.dst !== undefined &&
  op.dst.x <= box.x && op.dst.y <= box.y &&
  op.dst.x + op.dst.width >= box.x + box.width &&
  op.dst.y + op.dst.height >= box.y + box.height

const painted = (calls, target, box) => calls.ops.some((op) => op.target?.id === target.id && covers(op, box))

await test('a frame is composed into a buffer neither on screen nor queued', async () => {
  const { state, calls, exports } = setup()

  assert.equal(await compose_and_present(state, [rect(0, 0, 16, 8)]), null)
  assert.equal(painted(calls, exports[1], rect(0, 0, 16, 8)), true, 'buffer 0 is still the one KMS scans')
  assert.equal(calls.ops.some((op) => op.target?.id === exports[0].id), false, 'the scanout buffer is untouched')
})

await test('a pending flip still leaves a buffer to compose into', async () => {
  const { state, calls, exports } = setup()
  state.backend.primeFront = 1
  state.backend.primeFlipTo = 2

  assert.equal(free_export(state.backend), 0)
  await compose_and_present(state, [rect(0, 0, 4, 4)])
  assert.equal(painted(calls, exports[0], rect(0, 0, 4, 4)), true)
})

await test('a prepared frame is never overwritten', async () => {
  const { state } = setup()
  state.backend.primeFront = 1
  state.backend.primeStaged = 2

  assert.equal(free_export(state.backend), 0)
  assert.equal(free_export({ ...state.backend, primeStaged: 0, primeFlipTo: 2 }), null)
})

await test('a buffer receives the damage it missed while it was off screen', async () => {
  const { state, calls, exports } = setup()
  const first = [rect(0, 0, 8, 8)]
  const second = [rect(4, 0, 8, 8)]
  const third = [rect(0, 4, 4, 4)]

  await compose_and_present(state, first)
  state.backend.primeFlipTo = 1
  await compose_and_present(state, second)
  state.backend.primeFlipTo = null
  state.backend.primeStaged = 2
  state.backend.primeFront = 1
  state.backend.primeFlipTo = 2
  await compose_and_present(state, third)

  assert.equal(painted(calls, exports[0], second[0]), true, 'the oldest buffer catches the damage it missed')
  assert.equal(painted(calls, exports[0], third[0]), true, 'and the damage of this frame')
  assert.equal(painted(calls, exports[1], first[0]), true, 'the first frame went to the free buffer')
})

await test('the CPU path composes into the scanout image', async () => {
  const { state, calls, exports } = setup()
  state.backend.exportImages = null

  assert.equal(await compose_and_present(state, [rect(0, 0, 16, 8)]), null)
  assert.equal(painted(calls, state.backend.scanoutImage, rect(0, 0, 16, 8)), true)
  assert.equal(calls.ops.some((op) => String(op.target?.id ?? '').startsWith('export')), false)
  assert.deepEqual(exports.length, 3)
})

// A present is completed so early in the frame that a vsync-paced client can
// still render and present again for the next vblank; completing on the target
// vblank halves the achievable rate on a 120 Hz panel.
await test('a present runs half a frame before its target vblank', async () => {
  assert.equal(present_lead(8333), 4166)
  assert.equal(present_lead(16666), 8333)
})
