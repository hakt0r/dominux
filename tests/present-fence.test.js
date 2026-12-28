// present-fence — a client that renders on the GPU presents its pixmap with a
// fence that signals when the drawing is done. Copying before that signal reads
// a half-drawn buffer, which is the flicker a GPU-rendered window shows.

import { assert, test } from 'test:runner'
import { create_state } from '../src/server/state.js'
import { create_client } from '../src/server/connection.js'
import { present } from '../src/server/present.js'
import { PRESENT_OPTION } from 'rt:x11/server/protocol/present.js'

const WINDOW = 0x400001
const PIXMAP = 0x400002
const FENCE = 0x400003

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

const page = (value) => {
  const bytes = new Uint8Array(8)
  new DataView(bytes.buffer).setBigUint64(0, value, true)
  return bytes
}

const page_shim = (value) => ({ read_bytes: () => Promise.resolve(page(value)) })

const quiet = async (task) => {
  const original = console.error
  console.error = () => {}
  try {
    return await task()
  } finally {
    console.error = original
  }
}

const setup = () => {
  const state = create_state({ width: 64, height: 32 })
  const client = create_client(state, 0, 'test')
  state.clients = [client]
  state.resources.set(WINDOW, {
    type: 'window',
    id: WINDOW,
    owner: client.id,
    parent: state.screen.root,
    children: [],
    x: 0,
    y: 0,
    width: 16,
    height: 16,
    borderWidth: 0,
    depth: 24,
    class: 1,
    mapped: true,
    attributes: { eventMasks: new Map() },
  })
  state.resources.set(PIXMAP, { type: 'pixmap', id: PIXMAP, owner: client.id, width: 16, height: 16, depth: 24 })
  return { state, client }
}

const fence_record = (client, imported, current = imported) => ({
  type: 'fence',
  id: FENCE,
  owner: client.id,
  drawable: PIXMAP,
  triggered: false,
  shim: page_shim(current),
  pointer: {},
  fenceValue: imported,
})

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

await test('a present waits until the fence page advances', async () => {
  const { state, client } = setup()
  const fence = fence_record(client, 0n)
  state.resources.set(FENCE, fence)
  await quiet(async () => {
    present(state, record(FENCE))
    await settle()
    assert.equal(state.presentFences.length, 1, 'the copy is held until the page advances')
    fence.shim = page_shim(1n)
    await state.flushReadbacks(state)
    assert.equal(state.presentFences.length, 0, 'the advanced page releases the copy')
  })
})

await test('a fence whose page already advanced does not delay the present', async () => {
  const { state, client } = setup()
  state.resources.set(FENCE, fence_record(client, 0n, 1n))
  await quiet(async () => {
    present(state, record(FENCE))
    await settle()
    assert.equal((state.presentFences ?? []).length, 0, 'the advanced page is already done')
  })
})

await test('a fence without a readable page never wedges the present', async () => {
  const { state, client } = setup()
  state.resources.set(FENCE, { type: 'fence', id: FENCE, owner: client.id, triggered: false })
  await quiet(async () => {
    present(state, record(FENCE))
    await settle()
    assert.equal((state.presentFences ?? []).length, 0, 'an unmapped fence degrades to ready')
  })
})

await test('a present with no fence is delivered immediately', async () => {
  const { state } = setup()
  await quiet(async () => {
    present(state, record(0))
    await settle()
    assert.equal((state.presentFences ?? []).length, 0, 'nothing to wait for')
  })
})
