// notify-geometry — toast height changes resize only with the matching frame
// flip: the layout move precedes the document update and the visible window
// commits before Present.

import { assert, test } from 'test:runner'
import { create_notifications, TOAST_WIDTH, toast_height } from '../src/notify/index.js'
import { create_popup } from '../src/tray/popup.js'
import { fake_bus, fixture, flush, last_reply, method, send_notify } from './notify-helpers.js'

const frame_message = (seq, width, height) =>
  JSON.stringify({ type: 'frame', seq, window: 42, width, height, stride: width * 4, depth: 32, y: 0 })

const native_of = (order) => {
  const calls = []
  const inbox = []
  const record = (kind, ...rest) => {
    calls.push([kind, ...rest])
    order.push(kind)
    return kind
  }
  return {
    calls,
    inbox,
    async open(document, x, y, width, height) {
      record('open', document, x, y, width, height)
      return 0
    },
    async update(document) {
      record('update', document)
      return 0
    },
    async prefetch(document, width, height) {
      record('prefetch', document, width, height)
      return 0
    },
    async move(x, y, width, height) {
      record('move', `${width}x${height}`)
      return 0
    },
    async show() {
      record('show')
      return 0
    },
    async close() {
      record('close')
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

const frames_of = (order) => {
  const seen = []
  return {
    seen,
    async warm() {},
    reset() {},
    async deliver(message, before) {
      if (typeof before === 'function') await before(message)
      seen.push({ width: message.width, height: message.height })
      order.push('present')
      return true
    },
    async close() {},
  }
}

const service_of = (native, frames) => {
  const bus = fake_bus()
  const popup = create_popup({ native, frames })
  let clock = 1000
  const service = create_notifications({
    bus,
    open_popup: () => popup,
    display: { width: 1000, height: 800 },
    now: () => clock,
  })
  return { bus, service, popup }
}

const heights = () => ({
  short: toast_height({ summary: 'Short', body: 'x', prompt: null, actions: [] }),
  tall: toast_height({ summary: 'Tall', body: 'x'.repeat(200), prompt: null, actions: [] }),
})

test('a taller notification moves the layout before updating the document', async () => {
  const order = []
  const native = native_of(order)
  const frames = frames_of(order)
  const { bus, service } = service_of(native, frames)
  await service.start()
  const { tall } = heights()
  await send_notify(bus, { summary: 'Short', body: 'x', expire_timeout: -1 })
  await service.pump(1000)
  native.inbox.push(frame_message(1, TOAST_WIDTH, heights().short))
  await service.pump(1000)
  assert.equal(frames.seen.length, 1)

  await send_notify(bus, { summary: 'Tall', body: 'x'.repeat(200), expire_timeout: -1 })
  await service.pump(1000)
  const kinds = native.calls.map((call) => call[0])
  const move_at = kinds.lastIndexOf('move')
  const update_at = kinds.lastIndexOf('update')
  assert.ok(move_at > 0)
  assert.ok(update_at > move_at, 'the target geometry is set before the document loads')
  assert.equal(native.calls[move_at][1], `${TOAST_WIDTH}x${tall}`)
  assert.equal(frames.seen.length, 1, 'no frame is presented for the stale geometry')

  for (let seq = 2; seq <= 4; seq += 1) {
    native.inbox.push(frame_message(seq, TOAST_WIDTH, heights().short))
    await service.pump(1000)
  }
  assert.equal(frames.seen.length, 1, 'old-size frames never reach the screen during a resize')

  native.inbox.push(frame_message(5, TOAST_WIDTH, tall))
  await service.pump(1000)
  assert.deepEqual(frames.seen[1], { width: TOAST_WIDTH, height: tall })
  const moves = native.calls.filter((call) => call[0] === 'move' && call[1] === `${TOAST_WIDTH}x${tall}`)
  assert.equal(moves.length, 2, 'the matching frame commits the pending geometry')
  assert.deepEqual(order.slice(-3), ['move', 'present', 'show'])
})

test('a shorter notification shrinks the window before its document is replaced', async () => {
  const order = []
  const native = native_of(order)
  const frames = frames_of(order)
  const { bus, service } = service_of(native, frames)
  await service.start()
  const { short, tall } = heights()
  await send_notify(bus, { summary: 'Tall', body: 'x'.repeat(200), expire_timeout: -1 })
  await service.pump(1000)
  assert.equal(native.calls.find((call) => call[0] === 'open')[5], tall)
  native.inbox.push(frame_message(1, TOAST_WIDTH, tall))
  await service.pump(1000)

  await send_notify(bus, { summary: 'Short', body: 'x', expire_timeout: -1 })
  await service.pump(1000)
  const kinds = native.calls.map((call) => call[0])
  assert.ok(kinds.lastIndexOf('move') < kinds.lastIndexOf('update'))
  assert.equal(native.calls[kinds.lastIndexOf('move')][1], `${TOAST_WIDTH}x${short}`)
  native.inbox.push(frame_message(2, TOAST_WIDTH, short))
  await service.pump(1000)
  assert.deepEqual(frames.seen.at(-1), { width: TOAST_WIDTH, height: short })
  assert.deepEqual(order.slice(-3), ['move', 'present', 'show'])
})

test('a disappearing top toast moves to the next height before rerendering', async () => {
  const { bus, popup, service } = fixture()
  await service.start()
  await send_notify(bus, { summary: 'Tall', body: 'x'.repeat(200), expire_timeout: -1 })
  const newest = await send_notify(bus, { summary: 'Short', body: 'x', expire_timeout: -1 })
  await service.pump(1000)
  const record = popup.current
  const { short, tall } = heights()
  assert.equal(record.height, short)

  record.events.length = 0
  bus.deliver(method('CloseNotification', 'u', [newest]))
  await flush()
  await service.pump(1000)
  assert.deepEqual(record.events.slice(0, 2), ['move', 'update'])
  assert.equal(record.height, tall)
  assert.ok(record.document.includes('Tall'))
  assert.equal(last_reply(bus).signature, '')
})

test('the popup handle commits pending geometry only when the matching frame is presented', async () => {
  const order = []
  const native = native_of(order)
  const frames = frames_of(order)
  const popup = create_popup({ native, frames })
  const handle = await popup.open({ document: 'one', x: 0, y: 24, width: 300, height: 100 })
  await handle.move({ x: 0, y: 24, width: 300, height: 160 })
  const first_moves = native.calls.filter((call) => call[0] === 'move' && call[1] === '300x160')
  assert.equal(first_moves.length, 1, 'a move only requests the new layout')

  for (let seq = 1; seq <= 3; seq += 1) {
    native.inbox.push(frame_message(seq, 300, 100))
    await handle.poll()
  }
  assert.equal(frames.seen.length, 0, 'stale-size frames are dropped while a resize is pending')

  native.inbox.push(frame_message(4, 300, 160))
  const message = await handle.poll()
  assert.equal(message.type, 'frame')
  assert.deepEqual(frames.seen, [{ width: 300, height: 160 }])
  const moves = native.calls.filter((call) => call[0] === 'move' && call[1] === '300x160')
  assert.equal(moves.length, 2, 'presenting the matching frame commits the geometry')
  assert.deepEqual(order.slice(-3), ['move', 'present', 'show'])
})

