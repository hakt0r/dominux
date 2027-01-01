// present-sync — the fence page reader, the dma-buf sync-file wait and the
// Present 1.4 PixmapSynced wire layout.

import { assert, test } from 'test:runner'
import {
  fence_done,
  pixmap_ready,
  read_fence_value,
  wait_dmabuf_read,
  wait_sync_file,
} from '../src/server/present-fence.js'
import { create_state } from '../src/server/state.js'
import { install_extensions } from '../src/server/extensions.js'
import { create_client, receive, take_output } from '../src/server/connection.js'
import { select_input } from '../src/server/present.js'
import { wait_renderer } from '../src/backend/display.js'
import { prime_wait } from '../src/backend/render-wait.js'
import { settle_ready, settle_within } from '../src/backend/vk/submit.js'
import { PRESENT } from 'rt:x11/server/protocol/present.js'
import { ERROR } from 'rt:x11/server/protocol/opcodes.js'
import { i16, request, setup_request, u32 } from './wire.js'

const POINTER = { at: 0 }
const MASK_ALL = 7
const EXPORT_SYNC_FILE = 0xC0086202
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

const fake_shim = ({ ioctl_result = 0, exported = 77 } = {}) => {
  const memory = new Map()
  const calls = { ioctl: [], close: [], writes: [] }
  let next = 0
  const alloc = () => {
    const block = { id: next++ }
    memory.set(block, new Uint8Array(8))
    return block
  }
  const write_bytes = (block, bytes) => {
    memory.set(block, Uint8Array.from(bytes))
    calls.writes.push(Uint8Array.from(bytes))
    return 0
  }
  const read_bytes = (block, length) => memory.get(block).slice(0, length)
  const ioctl = async (fd, request_number, block) => {
    calls.ioctl.push({ fd, request: request_number })
    if (ioctl_result !== 0) return ioctl_result
    new DataView(memory.get(block).buffer).setInt32(4, exported, true)
    return 0
  }
  const free = () => 0
  const close = async (fd) => {
    calls.close.push(fd)
    return 0
  }
  return { alloc, write_bytes, read_bytes, ioctl, free, close, calls }
}

const fake_wait = (result) => {
  const calls = []
  const wait = async (fd, ms) => {
    calls.push({ fd, ms })
    return result
  }
  return { calls, wait }
}

await test('read_fence_value reads the little-endian page value', async () => {
  assert.equal(await read_fence_value(page_shim(0n), POINTER), 0n, 'a zero page')
  assert.equal(await read_fence_value(page_shim(7n), POINTER), 7n, 'an advanced page')
})

await test('read_fence_value degrades to null without a page, shim or read', async () => {
  assert.equal(await read_fence_value(page_shim(1n), null), null, 'no pointer')
  assert.equal(await read_fence_value(null, POINTER), null, 'no shim')
  const broken = { read_bytes: () => Promise.reject(new Error('gone')) }
  assert.equal(await read_fence_value(broken, POINTER), null, 'a read error')
})

await test('fence_done compares the page with the value read at import', async () => {
  const fence = { triggered: false, pointer: POINTER, shim: page_shim(0n), fenceValue: 0n }
  assert.equal(await fence_done(fence), false, 'an unchanged page is not done')
  fence.shim = page_shim(1n)
  assert.equal(await fence_done(fence), true, 'an advanced page is done')
  assert.equal(await fence_done({ ...fence, pointer: null }), true, 'an unreadable page is done')
  assert.equal(await fence_done({ ...fence, triggered: true }), true, 'an explicitly triggered fence is done')
})

await test('wait_sync_file exports a read fence, waits on it and closes it', async () => {
  const shim = fake_shim()
  const waiter = fake_wait(true)
  assert.equal(await wait_sync_file(shim, 9, 4000, waiter.wait), true)
  assert.deepEqual(shim.calls.ioctl, [{ fd: 9, request: EXPORT_SYNC_FILE }])
  assert.deepEqual([...shim.calls.writes[0]], [1, 0, 0, 0, 0, 0, 0, 0], 'flags = DMA_BUF_SYNC_READ')
  assert.deepEqual(waiter.calls, [{ fd: 77, ms: 4 }])
  assert.deepEqual(shim.calls.close, [77], 'the sync file is closed')
})

await test('a timed-out dma-buf wait still closes the sync file', async () => {
  const shim = fake_shim()
  const waiter = fake_wait(false)
  assert.equal(await wait_sync_file(shim, 9, 2000, waiter.wait), false)
  assert.deepEqual(waiter.calls, [{ fd: 77, ms: 2 }])
  assert.deepEqual(shim.calls.close, [77])
})

await test('an export failure skips the wait and the close', async () => {
  const shim = fake_shim({ ioctl_result: -1 })
  const waiter = fake_wait(true)
  assert.equal(await wait_sync_file(shim, 9, 1000, waiter.wait), false)
  assert.equal(waiter.calls.length, 0)
  assert.equal(shim.calls.close.length, 0)
})

await test('wait_dmabuf_read skips a pixmap without a dma-buf descriptor', async () => {
  assert.equal(await wait_dmabuf_read({}, { width: 4 }, 4000), false)
})

await test('wait_dmabuf_read waits through the state shim and injected waiter', async () => {
  const shim = fake_shim()
  const waiter = fake_wait(true)
  const state = { presentShim: Promise.resolve(shim), presentWait: waiter.wait }
  assert.equal(await wait_dmabuf_read(state, { fd: 4 }, 4000), true)
  assert.deepEqual(shim.calls.ioctl, [{ fd: 4, request: EXPORT_SYNC_FILE }])
  assert.deepEqual(waiter.calls, [{ fd: 77, ms: 4 }])
})

await test('pixmap_ready asks the sync file without sleeping', async () => {
  const ready = { presentShim: Promise.resolve(fake_shim()), presentWait: fake_wait(true).wait }
  const waiting = { presentShim: Promise.resolve(fake_shim()), presentWait: fake_wait(false).wait }
  assert.equal(await pixmap_ready(ready, { fd: 4 }), true)
  assert.equal(await pixmap_ready(waiting, { fd: 4 }), false)
})

await test('the implicit fence wait has a zero timeout', async () => {
  const shim = fake_shim()
  const waiter = fake_wait(false)
  await pixmap_ready({ presentShim: Promise.resolve(shim), presentWait: waiter.wait }, { fd: 4 })
  assert.deepEqual(waiter.calls, [{ fd: 77, ms: 0 }], 'the isolate never sleeps on the GPU fence')
  assert.deepEqual(shim.calls.close, [77])
})

await test('a pixmap without a descriptor needs no fence wait', async () => {
  assert.equal(await pixmap_ready({ presentShim: Promise.resolve(null) }, { width: 4 }), true)
})

const open = () => {
  const state = create_state({ config: { noauth: true } })
  install_extensions(state)
  const client = create_client(state, 0, 'test')
  receive(state, client, setup_request())
  take_output(client)
  return { state, client }
}

const add_drawables = (state, client) => {
  const window = client.base | 0x100
  const pixmap = client.base | 0x101
  state.resources.set(window, {
    type: 'window',
    id: window,
    owner: client.id,
    parent: state.screen.root,
    children: [],
    x: 0,
    y: 0,
    width: 4,
    height: 4,
    borderWidth: 0,
    depth: 24,
    class: 1,
    mapped: true,
    attributes: { backgroundPixel: 0, eventMasks: new Map() },
    properties: new Map(),
  })
  state.resources.set(pixmap, { type: 'pixmap', id: pixmap, owner: client.id, width: 4, height: 4, depth: 24 })
  select_input(state, client, client.base | 0x102, window, MASK_ALL)
  return { window, pixmap }
}

const plain_body = (window, pixmap, serial, options) => [
  ...u32(window),
  ...u32(pixmap),
  ...u32(serial),
  ...u32(0),
  ...u32(0),
  ...i16(0),
  ...i16(0),
  ...u32(0),
  ...u32(0),
  ...u32(0),
  ...u32(options),
  0,
  0,
  0,
  0,
  ...u32(0),
  ...u32(0),
  ...u32(0),
  ...u32(0),
  ...u32(0),
  ...u32(0),
]

const synced_body = (window, pixmap, serial, options, target) => [
  ...u32(window),
  ...u32(pixmap),
  ...u32(serial),
  ...u32(0x11111111),
  ...u32(0x22222222),
  ...i16(-3),
  ...i16(7),
  ...u32(0x33333333),
  ...u32(0x44444444),
  ...u32(0x55555555),
  ...u32(0x66666666),
  ...u32(0x77777777),
  ...u32(0x88888888),
  ...u32(0x99999999),
  ...u32(options),
  0,
  0,
  0,
  0,
  ...u32(target & 0xffffffff),
  ...u32(Math.floor(target / 0x100000000)),
  ...u32(0),
  ...u32(0),
  ...u32(0),
  ...u32(0),
]

await test('PixmapSynced is rejected while syncobj capability is off', async () => {
  const { state, client } = open()
  const { window, pixmap } = add_drawables(state, client)
  const major = state.byName.get('PRESENT').major
  const target = 0x123456788
  await quiet(async () => {
    receive(state, client, request(major, PRESENT.PixmapSynced, synced_body(window, pixmap, 9, 1, target)))
    await settle()
    const output = take_output(client)
    assert.ok(output !== null, 'PixmapSynced answers with an error')
    assert.equal(output.bytes[0], 0, 'packet type is Error')
    assert.equal(output.bytes[1], ERROR.Value, 'a Value error per Present 1.4')
  })
})

await test('a failed copy is reported while the present still completes', async () => {
  const { state, client } = open()
  const { window, pixmap } = add_drawables(state, client)
  const major = state.byName.get('PRESENT').major
  const messages = []
  const original = console.error
  console.error = (...args) => messages.push(args.map(String).join(' '))
  try {
    receive(state, client, request(major, PRESENT.Pixmap, plain_body(window, pixmap, 5, 1)))
    await settle()
    const output = take_output(client)
    assert.ok(messages.some((message) => message.includes('PresentCopyError')), 'the failure is logged')
    assert.equal(output.bytes.length, 72, 'Complete and Idle still reach the client')
  } finally {
    console.error = original
  }
})

await test('the composition wait joins the fence instead of submitting again', async () => {
  let submits = 0
  const renderer = {
    serial: Promise.resolve(),
    ops: [],
    pending: false,
    flush: () => {
      submits += 1
    },
  }
  assert.equal(await wait_renderer(renderer), undefined)
  assert.equal(submits, 0, 'an empty op queue is only settled')
})

await test('the composition wait queues behind an in-flight flush', async () => {
  const order = []
  const renderer = { serial: Promise.resolve(), ops: [], pending: false }
  renderer.serial = Promise.resolve().then(() => order.push('flush'))
  await wait_renderer(renderer)
  order.push('wait')
  assert.deepEqual(order, ['flush', 'wait'])
})

const fence_renderer = (status) => ({
  pending: true,
  pendingBuffers: [],
  fence: 9n,
  ctx: { device: 1n, instance: null, loader: { resolve: () => async () => status } },
})

await test('settle_ready does not block on a running render fence', async () => {
  const renderer = fence_renderer(1)
  assert.equal(await settle_ready(renderer), false, 'VK_NOT_READY keeps the frame pending')
  assert.equal(renderer.pending, true, 'the submission is not reaped early')
})

await test('settle_ready reaps the frame once the fence signals', async () => {
  const renderer = fence_renderer(0)
  assert.equal(await settle_ready(renderer), true, 'VK_SUCCESS is ready')
  assert.equal(renderer.pending, false)
})

await test('settle_ready skips a renderer with no submission in flight', async () => {
  const renderer = fence_renderer(0)
  renderer.pending = false
  assert.equal(await settle_ready(renderer), true)
})

const timed_renderer = (wait_status) => ({
  pending: true,
  pendingBuffers: [],
  ops: [],
  scratch: { fences: {} },
  serial: Promise.resolve(),
  fence: 9n,
  ctx: {
    device: 1n,
    instance: null,
    loader: {
      resolve: async (_instance, name) =>
        name === 'vkGetFenceStatus'
          ? async () => 1
          : name === 'vkWaitForFences'
          ? async () => wait_status
          : async () => 0,
    },
  },
})

await test('settle_within defers when the bounded fence wait times out', async () => {
  const renderer = timed_renderer(2)
  assert.equal(await settle_within(renderer, 1000n), false, 'VK_TIMEOUT keeps the frame pending')
  assert.equal(renderer.pending, true, 'the submission is not reaped')
})

await test('settle_within reaps a fence that signals inside its budget', async () => {
  const renderer = timed_renderer(0)
  assert.equal(await settle_within(renderer, 1000n), true, 'the fence signalled')
  assert.equal(renderer.pending, false, 'the submission is reaped')
})

await test('prime_wait waits for the render fence instead of deferring a frame', async () => {
  const renderer = timed_renderer(0)
  assert.equal(await prime_wait(renderer), true, 'the frame is ready in this tick')
  assert.equal(renderer.pending, false, 'the render fence was joined')
})

await test('prime_wait still defers a frame whose render fence times out', async () => {
  const renderer = timed_renderer(2)
  assert.equal(await prime_wait(renderer), false, 'the frame stays deferred')
  assert.equal(renderer.pending, true, 'the submission remains pending')
})
