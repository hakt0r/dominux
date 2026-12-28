// wayland-capture — image-copy-capture sources/frames over readback and the
// optional screencopy gate.

import { assert, test } from 'test:runner'
import { create_state } from '../src/server/state.js'
import {
  capture_enabled,
  copy_frame_pixels,
  create_capture_bridge,
  negotiate_frame,
  screencopy_enabled,
} from '../src/wayland/capture.js'
import { EVENT_TYPES } from '../src/wayland/events.js'

const event = (fields) => ({
  type: 0,
  a: 0,
  b: 0,
  c: 0,
  d: 0,
  width: 0,
  height: 0,
  stride: 0,
  format: 0,
  fd: -1,
  text: '',
  ...fields,
})
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

const fake_host = () => {
  const calls = []
  return {
    calls,
    has: () => false,
    call: (name, ...args) => {
      calls.push([name, ...args])
      return Promise.resolve(0)
    },
  }
}

const make_state = (width = 64, height = 48) => {
  const state = create_state({ width, height })
  state.screen.width = width
  state.screen.height = height
  return state
}

const output_session = (bridge, id = 1) =>
  bridge.handle(event({ type: EVENT_TYPES.CAPTURE_SESSION, a: id, b: 0, c: 0, d: 0 }))

await test('capture defaults on while screencopy is opt-in', () => {
  assert.equal(capture_enabled({}), true)
  assert.equal(capture_enabled({ capture: false }), false)
  assert.equal(screencopy_enabled({}), false)
  assert.equal(screencopy_enabled({ screencopy: true }), true)
})

await test('frame negotiation checks transformed buffer size and produces full damage', () => {
  const full = negotiate_frame({
    sourceWidth: 640,
    sourceHeight: 480,
    transform: 0,
    bufferWidth: 640,
    bufferHeight: 480,
  })
  assert.equal(full.ok, true)
  assert.deepEqual(full.damage, { x: 0, y: 0, width: 640, height: 480 })
  const rotated = negotiate_frame({
    sourceWidth: 640,
    sourceHeight: 480,
    transform: 1,
    bufferWidth: 480,
    bufferHeight: 640,
  })
  assert.equal(rotated.ok, true)
  assert.equal(rotated.transform, 1)
  const wrong = negotiate_frame({
    sourceWidth: 640,
    sourceHeight: 480,
    transform: 0,
    bufferWidth: 640,
    bufferHeight: 400,
  })
  assert.equal(wrong.ok, false)
  assert.equal(wrong.reason, 1)
  assert.equal(copy_frame_pixels(new Uint8Array(4), 2, 2).length, 16)
  assert.equal(copy_frame_pixels(null, 2, 2), null)
})

await test('an output session captures pixels from readback and writes the client buffer', async () => {
  const state = make_state()
  const host = fake_host()
  const pixels = new Uint8Array(64 * 48 * 4).fill(7)
  const writes = []
  const bridge = create_capture_bridge(state, host, {
    readback: async (_state, source) => {
      assert.equal(source.kind, 'output')
      return pixels
    },
    write_frame: async (frame, buffer, bytes, width, height) => {
      writes.push({ frame, buffer, bytes, width, height })
      return 0
    },
  })
  const session = output_session(bridge)
  assert.equal(session.source.width, 64)
  assert.equal(session.source.height, 48)
  const frame = await bridge.handle(event({
    type: EVENT_TYPES.CAPTURE_FRAME,
    a: 10,
    b: 1,
    c: 77,
    width: 64,
    height: 48,
  }))
  assert.equal(frame.state, 'ready')
  assert.equal(writes.length, 1)
  assert.equal(writes[0].buffer, 77)
  assert.equal(writes[0].bytes.length, 64 * 48 * 4)
  assert.equal(writes[0].bytes[0], 7)
  await settle()
  assert.ok(
    host.calls.some(([name, id, w, h, t]) =>
      name === 'capture_session_configure' && id === 1 && w === 64 && h === 48 && t === 0
    ),
  )
  assert.ok(
    host.calls.some(([name, id, x, y, w, h]) =>
      name === 'capture_damage' && id === 10 && x === 0 && y === 0 && w === 64 && h === 48
    ),
  )
  assert.ok(host.calls.some(([name, id, transform]) => name === 'capture_ready' && id === 10 && transform === 0))
})

await test('a foreign-toplevel source follows the surface transform and rejects wrong buffers', async () => {
  const state = make_state()
  const host = fake_host()
  const window = { type: 'window', id: 0x500, width: 50, height: 40, x: 0, y: 0, mapped: true }
  state.resources.set(window.id, window)
  state.waylandSurfaces = new Map([[21, { id: 21, window, bufferTransform: 1 }]])
  let readSize = null
  const writes = []
  const bridge = create_capture_bridge(state, host, {
    readback: async (_state, source) => {
      readSize = { width: source.width, height: source.height, kind: source.kind }
      return new Uint8Array(source.box.width * source.box.height * 4)
    },
    write_frame: async (frame, buffer, bytes, width, height) => {
      writes.push({ frame, width, height })
      return 0
    },
  })
  const session = bridge.handle(event({ type: EVENT_TYPES.CAPTURE_SESSION, a: 2, b: 1, c: 21, d: 0 }))
  assert.equal(session.source.width, 50)
  assert.equal(session.source.height, 40)
  assert.equal(session.source.transform, 1)
  const failed = await bridge.handle(event({
    type: EVENT_TYPES.CAPTURE_FRAME,
    a: 11,
    b: 2,
    c: 78,
    width: 50,
    height: 40,
  }))
  assert.equal(failed.state, 'failed')
  assert.equal(failed.reason, 1)
  assert.deepEqual(host.calls.find(([name]) => name === 'capture_failed'), ['capture_failed', 11, 1])
  assert.equal(writes.length, 0, 'a mismatched buffer is never written')

  const ready = await bridge.handle(event({
    type: EVENT_TYPES.CAPTURE_FRAME,
    a: 12,
    b: 2,
    c: 79,
    width: 40,
    height: 50,
  }))
  assert.equal(ready.state, 'ready')
  assert.equal(readSize.kind, 'toplevel')
  assert.deepEqual(writes, [{ frame: 12, width: 40, height: 50 }])
  assert.ok(host.calls.some(([name, id, transform]) => name === 'capture_ready' && id === 12 && transform === 1))
})

await test('readback failure, stopped sessions and the disabled gate fail frames with reasons', async () => {
  const state = make_state()
  const host = fake_host()
  const bridge = create_capture_bridge(state, host, {
    readback: async () => null,
    write_frame: async () => 0,
  })
  output_session(bridge, 1)
  const unknown = await bridge.handle(event({
    type: EVENT_TYPES.CAPTURE_FRAME,
    a: 20,
    b: 1,
    c: 90,
    width: 64,
    height: 48,
  }))
  assert.equal(unknown.reason, 0)
  assert.deepEqual(host.calls.find(([name]) => name === 'capture_failed'), ['capture_failed', 20, 0])

  bridge.handle(event({ type: EVENT_TYPES.CAPTURE_CANCEL, a: 1 }))
  const stopped = await bridge.handle(event({
    type: EVENT_TYPES.CAPTURE_FRAME,
    a: 21,
    b: 1,
    c: 91,
    width: 64,
    height: 48,
  }))
  assert.equal(stopped.reason, 2)

  const offHost = fake_host()
  const disabled = create_capture_bridge(state, offHost, { enabled: false, readback: async () => new Uint8Array(0) })
  output_session(disabled, 3)
  const off = await disabled.handle(event({
    type: EVENT_TYPES.CAPTURE_FRAME,
    a: 22,
    b: 3,
    c: 92,
    width: 64,
    height: 48,
  }))
  assert.equal(off.reason, 2)
  assert.equal(offHost.calls.some(([name]) => name === 'capture_ready'), false)
})

await test('screencopy is refused unless enabled and then writes and reports damage', async () => {
  const state = make_state()
  const offHost = fake_host()
  const off = create_capture_bridge(state, offHost, { screencopy: false, write_screencopy: async () => 0 })
  off.handle(event({ type: EVENT_TYPES.SCREENCOPY_FRAME, a: 5, b: 0, c: 0 }))
  assert.ok(offHost.calls.some(([name, id]) => name === 'screencopy_failed' && id === 5))
  const refused = await off.handle(event({ type: EVENT_TYPES.SCREENCOPY_COPY, a: 5, b: 99, c: 1 }))
  assert.equal(refused.state, 'failed')

  const host = fake_host()
  const writes = []
  const on = create_capture_bridge(state, host, {
    screencopy: true,
    readback: async () => new Uint8Array(64 * 48 * 4).fill(9),
    write_screencopy: async (frame, buffer, bytes, width, height) => {
      writes.push({ frame, buffer, width, height, byte: bytes[0] })
      return 0
    },
  })
  on.handle(event({ type: EVENT_TYPES.SCREENCOPY_FRAME, a: 6, b: 0, c: 0 }))
  assert.deepEqual(host.calls.find(([name]) => name === 'screencopy_buffer'), [
    'screencopy_buffer',
    6,
    0,
    64,
    48,
    64 * 4,
  ])
  const copied = await on.handle(event({ type: EVENT_TYPES.SCREENCOPY_COPY, a: 6, b: 95, c: 1 }))
  assert.equal(copied.state, 'ready')
  assert.deepEqual(writes, [{ frame: 6, buffer: 95, width: 64, height: 48, byte: 9 }])
  assert.ok(host.calls.some(([name, id]) => name === 'screencopy_damage' && id === 6))
  assert.ok(host.calls.some(([name, id]) => name === 'screencopy_ready' && id === 6))
})
