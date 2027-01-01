// tray-popup-latency — the shared tray/popup path must not block the bar,
// must not resend identical geometry, must not render an action twice and must
// drain bounded batches of page messages in one tick.

import { assert, test } from 'test:runner'
import { readFile } from 'rt:io'
import { create_popup } from '../src/tray/popup.js'
import { create_host } from '../src/tray/host.js'
import { menu_document } from '../src/tray/kit.js'
import { create_provider, item, menu, section } from '../src/tray/provider.js'
import { create_registry } from '../src/tray/registry.js'
import { fake_native, host_fixture, kinds } from './tray-popup-helpers.js'
import { fake_popup, kind_calls, net_model } from './tray-host-helpers.js'

const deferred = () => {
  let resolve = null
  const promise = new Promise((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const flush = async (rounds = 64) => {
  for (let index = 0; index < rounds; index += 1) await Promise.resolve()
}

test('dx_popup_move queues a job instead of blocking on the condvar', async () => {
  const source = await readFile(new URL('../native/popup/popup.c', import.meta.url).pathname, { encoding: 'utf8' })
  const start = source.indexOf('int dx_popup_move(')
  assert.ok(start >= 0)
  const end = source.indexOf('\nint dx_popup_eval(', start)
  const body = source.slice(start, end)
  assert.ok(body.includes('dx_push_job(DX_JOB_MOVE'), 'move goes through the non-blocking queue')
  assert.ok(!body.includes('dx_push_job_wait'), 'move never waits for the GTK thread')
  assert.ok(!source.includes('pthread_cond_timedwait'), 'no five-second condvar wait remains')
  const header = await readFile(new URL('../native/popup/popup_internal.h', import.meta.url).pathname, {
    encoding: 'utf8',
  })
  assert.ok(!header.includes('dx_push_job_wait'))
})

test('repeated identical moves on a popup handle do not reach native', async () => {
  const native = fake_native()
  const popup = create_popup({ native })
  const handle = await popup.open({ document: 'x', x: 10, y: 24, width: 320, height: 200 })
  const moves = () => native.calls.filter((call) => call[0] === 'move').length
  const box = { x: 10, y: 24, width: 320, height: 200 }
  assert.equal(await handle.move(box), true)
  assert.equal(moves(), 1)
  assert.equal(await handle.move(box), true)
  assert.equal(await handle.move(box), true)
  assert.equal(moves(), 1, 'identical committed/target moves are a no-op')

  assert.equal(await handle.move({ x: 20, y: 24, width: 320, height: 200 }), true)
  assert.equal(moves(), 2)
  assert.equal(await handle.move({ x: 10, y: 24, width: 320, height: 200 }), true)
  assert.equal(moves(), 3)
  assert.equal(await handle.move({ x: 10, y: 24, width: 320, height: 200 }), true)
  assert.equal(moves(), 3, 'returning to the committed box and repeating it is a no-op')
})

test('repeated identical size reports do not move the popup again', async () => {
  const { native, host } = host_fixture()
  await host.open('net', 40, 24)
  const moves = () => kinds(native).filter((kind) => kind === 'move').length
  const before = moves()
  const size = JSON.stringify({ type: 'size', seq: host.seq, width: 320, height: 180 })
  native.inbox.push(size)
  native.inbox.push(size)
  await host.poll()
  assert.equal(moves(), before + 1, 'the size storm collapses to one move')
  native.inbox.push(size)
  await host.poll()
  assert.equal(moves(), before + 1, 'a later identical report stays a no-op')
})

test('an action whose settlement leaves the model unchanged does not reload the document', async () => {
  const registry = { menu: () => net_model(), act: async () => true }
  const popup = fake_popup()
  const host = create_host({ registry, popup })
  await host.open('net', 40, 24)
  popup.inbox.push({ type: 'action', action: 'refresh', menu: 'net', action_id: 'noop' })
  await host.poll()
  await flush()
  assert.equal(kind_calls(popup, 'update').length, 0, 'the unchanged settlement skipped the reload')
  assert.equal(host.open_id, 'net')
})

test('a dismiss poll does not start a live refresh for the closing menu', async () => {
  let refreshes = 0
  const registry = {
    menu: () => net_model(),
    act: async () => true,
    needs_refresh: () => true,
    refresh_one: async () => {
      refreshes += 1
      return true
    },
  }
  const popup = fake_popup()
  const host = create_host({ registry, popup })
  await host.open('net', 40, 24)
  await flush()
  const settled = refreshes
  popup.inbox.push({ type: 'dismiss', menu: 'net' })
  await host.poll()
  await flush()
  assert.equal(host.open_id, null)
  assert.equal(refreshes, settled, 'the dismiss skipped the open-menu refresh')
})

test('host.busy covers the whole open and close lifecycle', async () => {
  const popup = fake_popup()
  const host = create_host({ registry: { menu: () => net_model(), act: async () => true }, popup })
  assert.equal(host.busy, false)
  const opening = host.open('net', 40, 24)
  assert.equal(host.busy, true, 'busy starts as soon as the open is queued')
  await opening
  assert.equal(host.busy, true)
  const closing = host.close()
  assert.equal(host.busy, true, 'the handle is still live until the close settles')
  await closing
  assert.equal(host.busy, false)
})

test('an action whose settlement matches the accepted model renders once', async () => {
  const gate = deferred()
  let title = 'Network 1'
  const provider = create_provider({
    id: 'net',
    title: 'Network',
    element: () => ({ text: 'net', tone: 'good' }),
    menu: () => menu({ title, sections: [section('', [item({ action: 'go', label: 'Go' })])] }),
    act: () => {
      title = 'Network 2'
      return gate.promise
    },
  })
  const registry = create_registry([provider])
  const popup = fake_popup()
  const host = create_host({ registry, popup })
  await host.open('net', 40, 24)
  popup.inbox.push({ type: 'action', action: 'go', menu: 'net', action_id: 'one' })
  await host.poll()
  await flush()
  assert.equal(kind_calls(popup, 'update').length, 1, 'the accepted model rendered once')
  gate.resolve(true)
  await flush()
  const updates = kind_calls(popup, 'update')
  assert.equal(updates.length, 1, 'settlement with the same model does not render again')
  assert.ok(updates[0][1].includes('Network 2'))
})

test('one poll drains multiple queued messages within a bounded budget', async () => {
  const seen = []
  const registry = {
    menu: () => net_model(),
    act: async (id, action) => seen.push(`${id}:${action}`),
  }
  const popup = fake_popup()
  const host = create_host({ registry, popup })
  await host.open('net', 40, 24)
  for (let index = 0; index < 12; index += 1) {
    popup.inbox.push({ type: 'action', action: `a${index}`, menu: 'net', action_id: `burst-${index}` })
  }
  await host.poll()
  assert.equal(seen.length, 12, 'all queued messages drained in one poll')
})

test('the drain budget is bounded and later polls finish the queue', async () => {
  const seen = []
  const registry = {
    menu: () => net_model(),
    act: async (id, action) => seen.push(`${id}:${action}`),
  }
  const popup = fake_popup()
  const host = create_host({ registry, popup })
  await host.open('net', 40, 24)
  for (let index = 0; index < 40; index += 1) {
    popup.inbox.push({ type: 'action', action: `b${index}`, menu: 'net', action_id: `budget-${index}` })
  }
  await host.poll()
  assert.ok(seen.length > 1, 'one poll drains more than a single message')
  assert.ok(seen.length < 40, 'the drain is bounded')
  for (let round = 0; round < 4 && seen.length < 40; round += 1) await host.poll()
  assert.equal(seen.length, 40)
})

test('a dismiss queued behind an action still preempts its completion', async () => {
  const gate = deferred()
  const registry = {
    menu: () => net_model(),
    act: async () => {
      await gate.promise
    },
  }
  const popup = fake_popup()
  const host = create_host({ registry, popup })
  await host.open('net', 40, 24)
  popup.inbox.push({ type: 'action', action: 'toggle', menu: 'net', action_id: 'preempt-batch' })
  popup.inbox.push({ type: 'dismiss', menu: 'net' })
  await host.poll()
  assert.equal(host.open_id, null)
  const updates = kind_calls(popup, 'update').length
  gate.resolve(true)
  await flush()
  assert.equal(host.open_id, null)
  assert.equal(kind_calls(popup, 'update').length, updates)
})

const client_script = () => {
  const scripts = [...menu_document(menu({ title: 'M', sections: [] })).matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map((match) => match[1])
  return scripts[scripts.length - 1]
}

const size_page = () => {
  const sent = []
  const frames = []
  const timers = []
  const observers = []
  let fonts_ready = null
  const body = { scrollWidth: 320, scrollHeight: 180 }
  const window = {
    devicePixelRatio: 1,
    webkit: { messageHandlers: { dominux: { postMessage: (payload) => sent.push(JSON.parse(payload)) } } },
  }
  const document = {
    body,
    addEventListener: () => {},
    querySelector: () => null,
    querySelectorAll: () => [],
    fonts: {
      ready: {
        then(callback) {
          fonts_ready = callback
          return { catch: () => {} }
        },
      },
    },
  }
  const requestAnimationFrame = (callback) => {
    frames.push(callback)
    return frames.length
  }
  const setTimeout = (callback) => {
    timers.push(callback)
    return timers.length
  }
  class ResizeObserver {
    constructor(callback) {
      this.callback = callback
      observers.push(this)
    }
    observe() {}
  }
  const run = new Function('window', 'document', 'requestAnimationFrame', 'setTimeout', 'ResizeObserver', client_script())
  run(window, document, requestAnimationFrame, setTimeout, ResizeObserver)
  const flush_frames = () => {
    for (let guard = 0; guard < 20 && frames.length > 0; guard += 1) {
      const queued = frames.splice(0)
      for (const callback of queued) callback()
    }
  }
  const resize = () => observers[0].callback([])
  const fonts = () => fonts_ready()
  return { sent, body, timers, flush_frames, resize, fonts }
}

test('initial sizing, resize and font changes each report once with change detection', () => {
  const page = size_page()
  page.flush_frames()
  assert.deepEqual(page.sent, [{ type: 'size', seq: 0, width: 320, height: 180 }])
  assert.equal(page.timers.length, 0, 'no unconditional layout timers remain')

  page.resize()
  page.resize()
  page.flush_frames()
  assert.equal(page.sent.length, 1, 'an unchanged measured size is not re-reported')

  page.body.scrollHeight = 240
  page.resize()
  page.resize()
  page.flush_frames()
  assert.deepEqual(page.sent.at(-1), { type: 'size', seq: 0, width: 320, height: 240 })

  page.body.scrollHeight = 200
  page.fonts()
  page.flush_frames()
  assert.deepEqual(page.sent.at(-1), { type: 'size', seq: 0, width: 320, height: 200 })
})
