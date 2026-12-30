import { assert, test } from 'test:runner'
import { create_host } from '../src/tray/host.js'
import { create_popup } from '../src/tray/popup.js'
import { item, menu, section } from '../src/tray/provider.js'

const model_of = (title, width) =>
  menu({
    title,
    width,
    sections: [section('', [item({ action: 'a', label: 'A' })])],
  })

const registry = {
  menu: (id) =>
    id === 'net' ? model_of('Network', 320) : id === 'bt' ? model_of('Bluetooth', 280) : null,
  act: async () => true,
}

const frame_message = ({ seq, doc, width, height }) =>
  JSON.stringify({ type: 'frame', seq, doc, window: 42, width, height, stride: width * 4, depth: 32, y: 0 })

const frames_of = () => {
  const seen = []
  return {
    seen,
    warm: async () => null,
    reset: () => {},
    async deliver(message, before) {
      if (typeof before === 'function') await before(message)
      seen.push(message)
      return true
    },
    async close() {},
  }
}

const native_of = () => {
  const calls = []
  const inbox = []
  return {
    calls,
    inbox,
    async open(document, x, y, width, height) {
      calls.push(['open', document, x, y, width, height])
      return 0
    },
    async update(document) {
      calls.push(['update', document])
      return 0
    },
    async prefetch(document, width, height) {
      calls.push(['prefetch', document, width, height])
      return 0
    },
    async move(x, y, width, height) {
      calls.push(['move', x, y, width, height])
      return 0
    },
    async show() {
      calls.push(['show'])
      return 0
    },
    async close() {
      calls.push(['close'])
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

const kinds = (calls) => calls.map((call) => call[0])
const last_of = (calls, kind) => calls.filter((call) => call[0] === kind).pop()
const box_of = (call) => ({ x: call[1], y: call[2], width: call[3], height: call[4] })

test('switching menus stages the new geometry before the new document and rejects old frames', async () => {
  const native = native_of()
  const frames = frames_of()
  const popup = create_popup({ native, frames })
  const host = create_host({ registry, popup })
  await host.open('net', 40, 24)
  const net_open = native.calls.find((call) => call[0] === 'open')
  const net_box = { x: net_open[2], y: net_open[3], width: net_open[4], height: net_open[5] }
  const net_seq = host.seq

  await host.open('bt', 160, 24)
  const bt_box = box_of(last_of(native.calls, 'move'))
  const updates = native.calls.filter((call) => call[0] === 'update')
  const move_at = native.calls.lastIndexOf(last_of(native.calls, 'move'))
  const update_at = native.calls.lastIndexOf(updates.pop())
  assert.ok(move_at < update_at, 'the target geometry is set before the document loads')
  assert.equal(host.open_id, 'bt')

  native.inbox.push(frame_message({ seq: 1, doc: net_seq, width: net_box.width, height: net_box.height }))
  await host.poll()
  assert.equal(frames.seen.length, 0, 'the old menu frame never reaches the screen')

  native.inbox.push(frame_message({ seq: 2, doc: host.seq, width: bt_box.width, height: bt_box.height }))
  await host.poll()
  assert.equal(frames.seen.length, 1)
  assert.equal(frames.seen[0].width, bt_box.width)
  assert.equal(frames.seen[0].height, bt_box.height)
  assert.equal(frames.seen[0].doc, host.seq)
})

test('a same-size stale document frame is dropped after a switch', async () => {
  const native = native_of()
  const frames = frames_of()
  const popup = create_popup({ native, frames })
  const handle = await popup.open({
    document: '<script>window.__dominux_seq=1</script>',
    x: 0,
    y: 24,
    width: 300,
    height: 100,
  })
  await handle.move({ x: 100, y: 24, width: 300, height: 100 })
  await handle.update('<script>window.__dominux_seq=2</script>')

  native.inbox.push(frame_message({ seq: 1, doc: 1, width: 300, height: 100 }))
  await handle.poll()
  assert.equal(frames.seen.length, 0)

  native.inbox.push(frame_message({ seq: 2, doc: 2, width: 300, height: 100 }))
  await handle.poll()
  assert.equal(frames.seen.length, 1)
  assert.equal(frames.seen[0].doc, 2)
  assert.equal(native.calls.filter((call) => call[0] === 'move').length, 2, 'the matching frame commits the move')
})

test('opening another menu while a close is pending orders close before the new load', async () => {
  const native = native_of()
  const calls = []
  const inbox = []
  let started = null
  let release = null
  const close_started = new Promise((resolve) => {
    started = resolve
  })
  const close_gate = new Promise((resolve) => {
    release = resolve
  })
  const gated = {
    ...native,
    async open(document, x, y, width, height) {
      calls.push(['open', document, x, y, width, height])
      return 0
    },
    async update(document) {
      calls.push(['update', document])
      return 0
    },
    async prefetch(document, width, height) {
      calls.push(['prefetch', document, width, height])
      return 0
    },
    async move(x, y, width, height) {
      calls.push(['move', x, y, width, height])
      return 0
    },
    async close() {
      calls.push(['close'])
      started()
      await close_gate
      return 0
    },
    async poll() {
      return inbox.shift() ?? null
    },
  }
  const popup = create_popup({ native: gated, frames: frames_of() })
  const host = create_host({ registry, popup })
  await host.open('net', 40, 24)
  calls.length = 0
  const closing = host.close()
  await close_started
  const opening = host.open('bt', 160, 24)
  release()
  await Promise.all([closing, opening])
  assert.equal(host.open_id, 'bt')
  assert.deepEqual(kinds(calls), ['close', 'prefetch', 'open'])
  assert.ok(calls[1][1].includes('<title>Bluetooth</title>'))
  assert.ok(calls[2][1].includes('<title>Bluetooth</title>'))
})

test('repeated fast switches settle on the last menu and drop queued stale frames', async () => {
  const native = native_of()
  const frames = frames_of()
  const popup = create_popup({ native, frames })
  const host = create_host({ registry, popup })
  await host.open('net', 40, 24)
  const net_first = native.calls.find((call) => call[0] === 'open')
  const net_box = { x: net_first[2], y: net_first[3], width: net_first[4], height: net_first[5] }
  native.inbox.push(frame_message({ seq: 1, doc: host.seq, width: net_box.width, height: net_box.height }))
  await host.poll()
  assert.equal(frames.seen.length, 1)

  await host.open('bt', 160, 24)
  const bt_box = box_of(last_of(native.calls, 'move'))
  const bt_seq = host.seq
  await host.open('net', 300, 24)
  const net_second = box_of(last_of(native.calls, 'move'))
  assert.equal(host.open_id, 'net')

  native.inbox.push(frame_message({ seq: 2, doc: bt_seq, width: bt_box.width, height: bt_box.height }))
  await host.poll()
  assert.equal(frames.seen.length, 1, 'the superseded menu frame is dropped')

  native.inbox.push(frame_message({ seq: 3, doc: host.seq, width: net_second.width, height: net_second.height }))
  await host.poll()
  assert.equal(frames.seen.length, 2)
  assert.equal(frames.seen[1].doc, host.seq)

  const burst = await Promise.all([
    host.open('bt', 160, 24),
    host.open('net', 300, 24),
    host.open('bt', 420, 24),
  ])
  assert.equal(host.open_id, 'bt')
  assert.deepEqual(burst.slice(0, 2), [null, null])
  assert.equal(burst[2], 'bt')
  assert.equal(native.calls.filter((call) => call[0] === 'open').length, 1)
})
