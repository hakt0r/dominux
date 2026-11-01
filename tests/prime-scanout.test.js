// prime-scanout — the prime path scans out a linear export buffer, so a composed
// frame may only land in a buffer the CRTC is not showing, is not about to show,
// and does not already hold a prepared frame. Three exports keep one such buffer
// free while a flip is in flight; each buffer also carries the damage it missed
// while it was off screen.

import { test, assert } from 'test:runner'
import { create_state } from '../src/server/state.js'
import { compose_and_present, free_export } from '../src/backend/compositor.js'
import { present_lead } from '../src/server/present.js'

const screen_image = (width, height) => ({ width, height, scanout: true })
const rect = (x, y, width, height) => ({ x, y, width, height })

const recording_renderer = (calls) => ({
  image: (width, height) => {
    calls.images += 1
    return { width, height, id: `image-${calls.images}` }
  },
  free_image: () => {},
  queue: (op) => calls.ops.push(op),
  transfer: (source, target, rects) => calls.transfers.push({ target, rects }),
  flush: () => null,
})

const setup = (width = 16, height = 8, count = 3) => {
  const state = create_state({ width, height })
  const calls = { images: 0, ops: [], transfers: [] }
  const exports = Array.from({ length: count }, (_, index) => ({ id: `export-${index}` }))
  state.backend = {
    renderer: recording_renderer(calls),
    scanoutImage: screen_image(width, height),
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

await test('a frame goes to a buffer that is neither on screen nor queued', async () => {
  const { state, calls, exports } = setup()

  assert.equal(await compose_and_present(state, [rect(0, 0, 16, 8)]), null)
  assert.equal(calls.transfers.length, 1)
  assert.equal(calls.transfers[0].target, exports[1], 'buffer 0 is still the one KMS scans')
})

await test('a pending flip still leaves a buffer to compose into', async () => {
  const { state, calls, exports } = setup()
  state.backend.primeFront = 1
  state.backend.primeFlipTo = 2

  assert.equal(free_export(state.backend), 0)
  await compose_and_present(state, [rect(0, 0, 4, 4)])
  assert.equal(calls.transfers[0].target, exports[0])
})

await test('a prepared frame is never overwritten', async () => {
  const { state, calls } = setup()
  state.backend.primeFront = 1
  state.backend.primeStaged = 2

  assert.equal(free_export(state.backend), 0)
  assert.equal(free_export({ ...state.backend, primeStaged: 0, primeFlipTo: 2 }), null)
  assert.equal(calls.transfers.length, 0)
})

await test('a buffer receives the damage it missed while it was off screen', async () => {
  const { state, calls } = setup()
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

  const targets = calls.transfers.map((entry) => entry.target.id)
  assert.deepEqual(targets, ['export-1', 'export-2', 'export-0'])
  assert.deepEqual(calls.transfers[2].rects, [first, second, third].flat(), 'everything the buffer missed')
})

await test('the CPU path does not transfer into an export buffer', async () => {
  const { state, calls } = setup()
  state.backend.exportImages = null

  assert.equal(await compose_and_present(state, [rect(0, 0, 16, 8)]), null)
  assert.equal(calls.transfers.length, 0)
})

// A present is completed so early in the frame that a vsync-paced client can
// still render and present again for the next vblank; completing on the target
// vblank halves the achievable rate on a 120 Hz panel.
await test('a present runs half a frame before its target vblank', async () => {
  assert.equal(present_lead(8333), 4166)
  assert.equal(present_lead(16666), 8333)
})
