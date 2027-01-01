// popup-eventfd — the popup notification fd wakes every waiter on enqueue,
// stays silent while idle, aborts cleanly on close and the bar/launcher loops
// no longer carry fixed popup poll intervals.

import { assert, test } from 'test:runner'
import { readFile, remove } from 'rt:io'
import { unix } from 'rt:net'
import { FD, waitAny } from 'rt:os'
import { create_popup } from '../src/tray/popup.js'

const READ_EVENTS = FD.READABLE | FD.HANGUP | FD.ERROR
const clock = () => (typeof performance === 'undefined' ? Date.now() : performance.now())
const source_of = (relative) => readFile(new URL(relative, import.meta.url).pathname, { encoding: 'utf8' })
const temp_path = (label) =>
  `/tmp/dominux-${label}-${Date.now()}-${Math.floor(Math.random() * 100000)}.sock`
const body_of = (source, name) => {
  const at = source.search(new RegExp(`^[A-Za-z_][A-Za-z0-9_ *]*\\b${name}\\s*\\(`, 'm'))
  if (at < 0) return ''
  const open = source.indexOf('{', at)
  let depth = 0
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1
    if (source[index] === '}') {
      depth -= 1
      if (depth === 0) return source.slice(open, index + 1)
    }
  }
  return ''
}

const open_pair = async (label) => {
  const path = temp_path(label)
  const listener = await unix.listen({ path }, { backlog: 4 })
  const writer = await unix.connect({ path })
  const reader = await listener.accept({ timeout: 1000 })
  return {
    path,
    reader,
    writer,
    signal: () => writer.sendmsg(Uint8Array.of(1), [], { timeout: 1000 }),
    drain: async () => {
      for (;;) {
        const message = await reader.recvmsg({ timeout: 0 }).catch(() => null)
        if (message === null || message === undefined) return
      }
    },
    close: async () => {
      await reader.close().catch(() => null)
      await writer.close().catch(() => null)
      await listener.close().catch(() => null)
      await remove(path).catch(() => null)
    },
  }
}

const fake_native = (fds) => {
  const inbox = []
  const calls = []
  return {
    calls,
    inbox,
    async enqueue(message) {
      inbox.push(message)
      await fds.signal()
    },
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
      await fds.drain()
      return 0
    },
    async poll() {
      calls.push(['poll'])
      const message = inbox.shift() ?? null
      if (message === null || inbox.length === 0) await fds.drain()
      return message
    },
    async alive() {
      return 1
    },
    event_fd: async () => fds.reader.fd,
    fd: async () => fds.reader.fd,
  }
}

test('the native popup exposes an eventfd signaled by enqueue and cleared by drain', async () => {
  const header = await source_of('../native/popup/popup.h')
  assert.ok(header.includes('dx_popup_event_fd'))
  const popup = await source_of('../native/popup/popup.c')
  assert.ok(popup.includes('eventfd('))
  assert.ok(popup.includes('dx_event_fd_signal'))
  assert.ok(popup.includes('dx_event_fd_clear'))
  assert.ok(popup.includes('g_unix_fd_add'))
  assert.ok(!popup.includes('g_idle_add(dx_on_drain'))
  assert.ok(!popup.includes('pthread_cond_timedwait'))
  const input = await source_of('../native/popup/popup_input.c')
  const push = body_of(input, 'dx_push_message')
  assert.ok(push.indexOf('dx_slot_count += 1') < push.indexOf('dx_event_fd_signal()'))
  const poll = body_of(popup, 'dx_popup_poll')
  assert.ok(poll.includes('dx_event_fd_clear()'))
  const close = body_of(popup, 'dx_popup_close')
  assert.ok(close.includes('dx_event_fd_clear()'))
  const open = body_of(popup, 'dx_popup_open')
  assert.ok(open.includes('dx_event_fd_clear()'))
})

test('popup waiting wakes immediately on the notification fd and stays idle otherwise', async () => {
  const pair = await open_pair('popup-wake')
  const native = fake_native(pair)
  const popup = create_popup({ native })
  try {
    const handle = await popup.open({ document: '<html>x</html>', x: 0, y: 0, width: 10, height: 10 })
    assert.equal(await popup.fd(), pair.reader.fd, 'the binding exposes the notification fd')
    const pending = handle.wait()
    const idle = await Promise.race([
      pending.then(() => 'woke'),
      waitAny([], { timeout: 25 }).then(() => 'idle'),
    ])
    assert.equal(idle, 'idle', 'an idle wait does not poll or wake on a timer')
    const started = clock()
    await native.enqueue('{"type":"dismiss"}')
    assert.equal(await pending, true, 'the waiter woke on enqueue')
    const elapsed = clock() - started
    assert.ok(elapsed < 15, `popup wake latency stayed event-driven (${elapsed.toFixed(2)}ms)`)
    assert.deepEqual(await handle.poll(), { type: 'dismiss' })
  } finally {
    await popup.close?.()
    await pair.close()
  }
})

test('a message queued before the wait starts still wakes it immediately', async () => {
  const pair = await open_pair('popup-early')
  const native = fake_native(pair)
  const popup = create_popup({ native })
  try {
    const handle = await popup.open({ document: '<html>x</html>', x: 0, y: 0, width: 10, height: 10 })
    await native.enqueue('{"type":"dismiss"}')
    const started = clock()
    assert.equal(await handle.wait(), true)
    assert.ok(clock() - started < 15, 'the queued notification remained readable')
    assert.deepEqual(await handle.poll(), { type: 'dismiss' })
  } finally {
    await pair.close()
  }
})

test('waitAny wakes on popup input alongside X11 readiness without a poll cap', async () => {
  const surface = await open_pair('popup-surface')
  const popup = await open_pair('popup-input')
  try {
    const waited = waitAny(
      [{ fd: surface.reader.fd, events: READ_EVENTS }, { fd: popup.reader.fd, events: READ_EVENTS }],
      { timeout: 1000 },
    )
    await waitAny([], { timeout: 10 })
    const started = clock()
    await popup.signal()
    const ready = await waited
    const elapsed = clock() - started
    assert.deepEqual(ready.map((entry) => entry.fd), [popup.reader.fd])
    assert.ok(elapsed < 15, `popup readiness woke the combined wait (${elapsed.toFixed(2)}ms)`)
  } finally {
    await surface.close()
    await popup.close()
  }
})

test('closing a popup aborts its wait and a new owner does not inherit it', async () => {
  const pair = await open_pair('popup-close')
  const native = fake_native(pair)
  const popup = create_popup({ native })
  try {
    const first = await popup.open({ document: 'one', x: 0, y: 0, width: 10, height: 10 })
    const waiting = first.wait()
    await waitAny([], { timeout: 10 })
    const second = await popup.open({ document: 'two', x: 0, y: 0, width: 10, height: 10 })
    assert.equal(await waiting, false, 'closing the old handle aborted its wait')
    assert.equal(first.closed, true)
    assert.equal(popup.active, true)
    await native.enqueue('{"type":"dismiss"}')
    assert.equal(await second.wait(), true)
    assert.deepEqual(await second.poll(), { type: 'dismiss' })
    const idle = second.wait()
    await waitAny([], { timeout: 5 })
    assert.equal(await second.close(), true)
    assert.equal(await idle, false, 'close cancels the pending fd wait')
    assert.equal(await second.wait(), false)
    assert.equal(popup.active, false)
  } finally {
    await pair.close()
  }
})

test('the bar and launcher loops carry no fixed popup poll intervals', async () => {
  const panel = await source_of('../src/bar/panel.js')
  const support = await source_of('../src/bar/panel/support.js')
  const main = await source_of('../src/launcher/main.js')
  const ui = await source_of('../src/launcher/ui.js')
  const warm = await source_of('../src/launcher/warm.js')
  const tray = await source_of('../src/tray/popup.js')
  assert.ok(panel.includes("from 'rt:os'") && panel.includes('waitAny'))
  assert.ok(!panel.includes('interactive_pacing_ms'))
  assert.ok(!panel.includes('INTERACTIVE_MS'))
  assert.ok(!support.includes('INTERACTIVE_MS'))
  assert.ok(!support.includes('interactive_pacing_ms'))
  assert.ok(!main.includes('POPUP_POLL_MS'))
  assert.ok(!main.includes('POLL_MS = 1'))
  assert.ok(ui.includes('waitFd') || ui.includes('handle.wait'))
  assert.ok(!warm.includes('VISIBLE_POLL_MS'))
  assert.ok(!warm.includes('VISIBLE_WAIT_MS'))
  assert.ok(!warm.includes('HIDDEN_WAIT_MS'))
  assert.ok(tray.includes('waitFd'))
})
