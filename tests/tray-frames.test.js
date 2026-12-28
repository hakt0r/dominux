// tray-frames — the popup's frame pipe: metadata read-back, buffer reuse and
// the one-upload-per-snapshot rule. Fake shim and presenter stand in for
// libdominux.so and the GPU, so this file never opens a device or a socket.

import { assert, test } from 'test:runner'
import { create_frame_pipe } from '../src/tray/frames.js'
import { create_popup } from '../src/tray/popup.js'
import { create_host } from '../src/tray/host.js'
import { create_registry } from '../src/tray/registry.js'
import { item, menu, section } from '../src/tray/provider.js'

const META_POINTER = 2

const frame_message = (overrides = {}) => ({
  type: 'frame',
  seq: 7,
  window: 0x2a,
  width: 4,
  height: 3,
  stride: 16,
  depth: 32,
  ...overrides,
})

const fake_shim = ({ width = 4, height = 3, stride = 16, seq = 9, top = 0 } = {}) => {
  const words = new DataView(new ArrayBuffer(28))
  words.setInt32(0, width, true)
  words.setInt32(4, height, true)
  words.setInt32(8, stride, true)
  words.setInt32(12, 32, true)
  words.setUint32(16, seq, true)
  words.setInt32(20, top, true)
  const state = { allocations: 0, frees: 0, pixels: new Uint8Array(stride * height) }
  return {
    allocations: () => state.allocations,
    frees: () => state.frees,
    set_seq: (value) => words.setUint32(16, value, true),
    async alloc() {
      state.allocations += 1
      return state.allocations
    },
    async free() {
      state.frees += 1
      return 0
    },
    async read_bytes(pointer, length) {
      return pointer === META_POINTER ? new Uint8Array(words.buffer.slice(0)) : state.pixels.slice(0, length)
    },
  }
}

const fake_native = (count) => {
  const calls = []
  return {
    calls,
    async frame(buffer, capacity, meta) {
      calls.push([buffer, capacity, meta])
      return count
    },
  }
}

const fake_frames = () => {
  const seen = []
  return {
    seen,
    warm: async () => null,
    async present(frame) {
      seen.push(frame)
      return true
    },
  }
}

test('a frame message reaches the presenter with its native geometry', async () => {
  const frames = fake_frames()
  const native = fake_native(48)
  const pipe = create_frame_pipe({ native, shim_of: async () => fake_shim(), frames })
  assert.equal(await pipe.deliver(frame_message()), true)
  const [frame] = frames.seen
  assert.equal(frame.width, 4)
  assert.equal(frame.height, 3)
  assert.equal(frame.stride, 16)
  assert.equal(frame.depth, 32)
  assert.equal(frame.seq, 9)
  assert.equal(frame.top, 0)
  assert.equal(frame.window, 0x2a)
  assert.equal(frame.bytes.length, 48)
  assert.equal(native.calls.length, 1)
})

test('a dirty band reaches the presenter with its row offset', async () => {
  const frames = fake_frames()
  const native = fake_native(32)
  const pipe = create_frame_pipe({ native, shim_of: async () => fake_shim({ height: 2, top: 700 }), frames })
  assert.equal(await pipe.deliver(frame_message({ height: 2 })), true)
  const [frame] = frames.seen
  assert.equal(frame.height, 2)
  assert.equal(frame.top, 700)
  assert.equal(frame.bytes.length, 32)
})

test('an unchanged snapshot sequence is not uploaded twice', async () => {
  const frames = fake_frames()
  const pipe = create_frame_pipe({ native: fake_native(48), shim_of: async () => fake_shim(), frames })
  assert.equal(await pipe.deliver(frame_message()), true)
  assert.equal(await pipe.deliver(frame_message()), null)
  assert.equal(frames.seen.length, 1)
})

test('a reopened resident popup presents its retained frame again', async () => {
  const frames = fake_frames()
  const pipe = create_frame_pipe({ native: fake_native(48), shim_of: async () => fake_shim(), frames })
  await pipe.deliver(frame_message())
  pipe.reset()
  assert.equal(await pipe.deliver(frame_message()), true)
  assert.equal(frames.seen.length, 2)
})

test('a new snapshot after a failed present is retried', async () => {
  const frames = fake_frames()
  let attempts = 0
  frames.present = async (frame) => {
    attempts += 1
    frames.seen.push(frame)
    return attempts === 1 ? new Error('no presenter') : true
  }
  const pipe = create_frame_pipe({ native: fake_native(48), shim_of: async () => fake_shim(), frames })
  assert.equal((await pipe.deliver(frame_message())) instanceof Error, true)
  assert.equal(await pipe.deliver(frame_message()), true)
  assert.equal(attempts, 2)
})

test('the transfer buffer is allocated once and reused across frames', async () => {
  const shim = fake_shim()
  const pipe = create_frame_pipe({ native: fake_native(48), shim_of: async () => shim, frames: fake_frames() })
  await pipe.deliver(frame_message({ seq: 1 }))
  shim.set_seq(10)
  await pipe.deliver(frame_message({ seq: 2 }))
  assert.equal(shim.allocations(), 2)
  assert.equal(shim.frees(), 0)
})

test('closing the frame pipe frees its transfer buffers and closes the frames target', async () => {
  const shim = fake_shim()
  let closed = 0
  const frames = {
    ...fake_frames(),
    async close() {
      closed += 1
    },
  }
  const pipe = create_frame_pipe({ native: fake_native(48), shim_of: async () => shim, frames })
  assert.equal(await pipe.deliver(frame_message()), true)
  assert.equal(shim.allocations(), 2)
  await pipe.close()
  assert.equal(shim.frees(), 2, 'the transfer block and metadata are freed')
  assert.equal(closed, 1, 'the frames target closes with the pipe')
})

test('a missing, malformed or truncated native frame is a value, not a throw', async () => {
  const broken = create_frame_pipe({
    native: fake_native(-1),
    shim_of: async () => fake_shim(),
    frames: fake_frames(),
  })
  assert.equal((await broken.deliver(frame_message())) instanceof Error, true)

  const malformed = create_frame_pipe({
    native: fake_native(48),
    shim_of: async () => fake_shim({ width: 0 }),
    frames: fake_frames(),
  })
  assert.equal((await malformed.deliver(frame_message())) instanceof Error, true)

  const truncated = create_frame_pipe({
    native: fake_native(4),
    shim_of: async () => fake_shim(),
    frames: fake_frames(),
  })
  assert.equal((await truncated.deliver(frame_message())) instanceof Error, true)
})

const popup_native = () => {
  const calls = []
  const inbox = []
  const state = { box: null }
  return {
    calls,
    inbox,
    box: () => state.box,
    async open(document, x, y, width, height) {
      state.box = { width, height }
      calls.push(['open', document, x, y, width, height])
      return 0
    },
    async update(document) {
      calls.push(['update', document])
      return 0
    },
    async prefetch() {
      return 0
    },
    async move() {
      return 0
    },
    async show() {
      calls.push(['show'])
      return 0
    },
    async close() {
      return 0
    },
    async poll() {
      return inbox.shift() ?? null
    },
    async alive() {
      return 1
    },
  }
}

const provider = () =>
  create_registry([{
    id: 'net',
    title: 'Network',
    interval: 5000,
    async refresh() {},
    element: () => ({ text: 'net', tone: 'good' }),
    menu: () => menu({ title: 'Network', sections: [section('Wi-Fi', [item({ action: 'toggle', label: 'Wi-Fi' })])] }),
    async act() {
      return true
    },
  }])

// The popup transport takes its X connection from `connection_of`; without that
// factory every frame is lost and the popup never maps. Both the DRI3 and the
// PutImage transport use it, so a pipe that always supplies it is correct.
test('the popup transport is built with an X connection factory', () => {
  const built = []
  create_frame_pipe({
    native: fake_native(48),
    shim_of: async () => fake_shim(),
    frames_of: (options) => {
      built.push(options)
      return fake_frames()
    },
  })
  assert.equal(built.length, 1)
  assert.equal(typeof built[0].connection_of, 'function')
})

test('opening a provider presents its menu frame and maps the popup', async () => {
  const native = popup_native()
  const frames = fake_frames()
  const opened = []
  const present = frames.present
  frames.present = async (frame) => {
    opened.push(frame)
    return present(frame)
  }
  const pipe = create_frame_pipe({ native: fake_native(48), shim_of: async () => fake_shim(), frames })
  const host = create_host({ registry: provider(), popup: create_popup({ native, frames: pipe }), milli: 1000 })
  assert.equal(await host.open('net', 40, 24), 'net')
  const document = native.calls.find((call) => call[0] === 'open')[1]
  assert.ok(document.includes('<title>Network</title>'))
  const box = native.box()
  native.inbox.push(JSON.stringify({
    type: 'frame',
    seq: 7,
    window: 0x2a,
    width: box.width,
    height: box.height,
    stride: 16,
    depth: 32,
    y: 0,
  }))
  await host.poll()
  assert.equal(opened.length, 1)
  assert.equal(native.calls.some((call) => call[0] === 'show'), true)
})
