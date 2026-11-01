// present-fence — a client that renders on the GPU presents its pixmap with a
// fence that signals when the drawing is done. Copying before that signal reads
// a half-drawn buffer, which is the flicker a GPU-rendered window shows.

import { test, assert } from 'test:runner'
import { create_state } from '../src/server/state.js'
import { create_client } from '../src/server/connection.js'
import { present } from '../src/server/present.js'
import { create_fence, set_fence_triggered } from '../src/server/sync-fence.js'
import { PRESENT_OPTION } from '../src/protocol/present.js'

const WINDOW = 0x400001
const PIXMAP = 0x400002
const FENCE = 0x400003

const setup = () => {
  const state = create_state({ width: 64, height: 32 })
  const client = create_client(state, 0, 'test')
  state.clients = [client]
  state.resources.set(WINDOW, {
    type: 'window', id: WINDOW, owner: client.id, parent: state.screen.root, children: [],
    x: 0, y: 0, width: 16, height: 16, borderWidth: 0, depth: 24, class: 1, mapped: true,
    attributes: { eventMasks: new Map() },
  })
  state.resources.set(PIXMAP, { type: 'pixmap', id: PIXMAP, owner: client.id, width: 16, height: 16, depth: 24 })
  return { state, client }
}

const record = (waitFence) => ({
  window: WINDOW,
  pixmap: PIXMAP,
  serial: 1,
  waitFence,
  idleFence: 0,
  xOffset: 0,
  yOffset: 0,
  options: PRESENT_OPTION.Async,
  targetMsc: 0,
  divisor: 0,
  remainder: 0,
  notifies: [],
})

await test('a present waits for its fence before the pixmap is read', async () => {
  const { state, client } = setup()
  assert.equal(create_fence(state, client, FENCE, PIXMAP, false), null, 'the fence starts untriggered')
  present(state, record(FENCE))
  await Promise.resolve()
  assert.equal(state.presentFences.length, 1, 'the copy is held until the fence signals')
  set_fence_triggered(state, state.resources.get(FENCE), true)
  await state.flushReadbacks(state)
  assert.equal(state.presentFences.length, 0, 'the triggered fence releases the copy')
})

await test('a present with no fence is delivered immediately', async () => {
  const { state } = setup()
  present(state, record(0))
  await Promise.resolve()
  assert.equal((state.presentFences ?? []).length, 0, 'nothing to wait for')
})
