// multihead-present — present fences follow every head, not just the primary,
// and a due multi-head frame is not held back by a fixed frame delay.

import { assert, test } from 'test:runner'
import { create_state } from '../src/server/state.js'
import { install_software } from '../src/backend/vk/software.js'
import { heads_flipping, install_aliases } from '../src/backend/head-model.js'
import { present } from '../src/server/present.js'
import { kms_timeout } from '../src/backend/kms-timeout.js'

const WINDOW = 0x400001
const PIXMAP = 0x400002
const FENCE = 0x400003
const settle = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms))

const make_head = (id, primary, flipPending) => ({
  id,
  outputId: id,
  name: `HEAD-${id}`,
  primary,
  active: true,
  flipPending,
  pendingFlip: null,
  primeAwait: null,
  primeStaged: null,
  width: 4,
  height: 4,
  mode: { vrefresh: 60 },
})

const setup = () => {
  const state = create_state({ width: 8, height: 8 })
  state.backend = {
    headless: false,
    nested: false,
    display: { poll_fds: [] },
    presentScanout: () => null,
    directPending: false,
  }
  install_software(state)
  const backend = state.backend
  backend.heads = [make_head(1, true, false), make_head(2, false, true)]
  install_aliases(backend)
  state.resources.set(WINDOW, {
    type: 'window',
    id: WINDOW,
    owner: 0,
    parent: state.screen.root,
    children: [],
    x: 0,
    y: 0,
    width: 2,
    height: 2,
    borderWidth: 0,
    depth: 24,
    class: 1,
    mapped: true,
    attributes: { backgroundPixel: 0, eventMasks: new Map() },
    properties: new Map(),
  })
  state.resources.set(PIXMAP, { type: 'pixmap', id: PIXMAP, owner: 0, width: 2, height: 2, depth: 24 })
  state.resources.set(FENCE, { type: 'fence', id: FENCE, owner: 0, triggered: false })
  return { state, backend }
}

const record = () => ({
  window: WINDOW,
  pixmap: PIXMAP,
  serial: 7,
  waitFence: 0,
  idleFence: FENCE,
  xOffset: 0,
  yOffset: 0,
  options: 0,
  targetMsc: 0,
  divisor: 0,
  remainder: 0,
  notifies: [],
})

await test('a copied present idles on its own flip while a secondary head is still flipping', async () => {
  const { state, backend } = setup()
  assert.equal(heads_flipping(backend), true, 'head 1 is flipping while the primary is idle')
  present(state, record())
  await settle()
  await state.flushReadbacks(state)
  assert.equal(state.presentAwaiting.length, 1, 'the present waits for the composed frame')
  state.frameComposed(state, 0)
  state.flipDone(state, 0, 10, 10000)
  await settle()
  assert.equal(state.resources.get(FENCE).triggered, true, 'the copy is complete, the pixmap is free')
  assert.equal(state.presentIdles.length, 0, 'no idle is held behind an unrelated head')
  backend.heads[1].flipPending = false
})

await test('a held direct source still waits for every head to flip', async () => {
  const { state, backend } = setup()
  present(state, record())
  await settle()
  state.presentSourceHeld(state, { pixmap: { id: PIXMAP }, record: null, records: [] })
  await state.flushReadbacks(state)
  assert.equal(state.presentHeld.length, 1, 'the source stays held while head 1 flips')
  backend.heads[1].flipPending = false
  await state.flushReadbacks(state)
  assert.equal(state.presentHeld.length, 0, 'the held source releases once every head is idle')
})

await test('a due multi-head frame wakes immediately instead of waiting four frames', () => {
  const state = {
    backend: {
      multihead: true,
      heads: [{
        name: 'HEAD-0',
        active: true,
        flipPending: true,
        nextFrameAt: 1000,
        pendingFlip: null,
        primeAwait: null,
        primeStaged: null,
        mode: { vrefresh: 60 },
      }],
      residualDamage: [],
      sceneDirty: false,
      headRenderPending: false,
    },
    presents: [],
  }
  assert.equal(kms_timeout(state, 2000), 0, 'an already due frame asks for no wait')
})
