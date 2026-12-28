import { assert, test } from 'test:runner'
import { create_memory_source, create_source, is_window_id, make_window_id } from '../src/mesh/source.js'
import { create_proxy } from '../src/mesh/proxy.js'
import { create_input } from '../src/mesh/input.js'
import { create_clipboard_service } from '../src/mesh/clipboard-service.js'
import { apply_subscribe, apply_unsubscribe, create_peer } from '../src/mesh/peer.js'
import { frame } from '../src/mesh/protocol.js'

const WINDOW = 'desktop-a/1/0x400001'
const OTHER = 'desktop-a/1/0x400002'

const meta = (window = WINDOW, overrides = {}) => ({
  window,
  title: 'Terminal',
  class: ['xterm', 'XTerm'],
  geometry: { x: 10, y: 20, width: 100, height: 80, border: 0 },
  override_redirect: false,
  transient_for: null,
  wm_type: 'normal',
  size_hints: { min_w: 0, min_h: 0, max_w: 0, max_h: 0 },
  parent: null,
  ...overrides,
})

await test('source normalizes window ids, lists/meta and records subscriptions', async () => {
  assert.equal(make_window_id('desktop-a', ':1', '0x400001'), WINDOW)
  assert.equal(is_window_id(WINDOW), true)
  assert.equal(is_window_id('bad'), false)
  const invalid = { window: 'not-a-window', geometry: { x: 0, y: 0, width: 1, height: 1, border: 0 } }
  const source = create_memory_source([meta(), meta(OTHER, { override_redirect: true }), invalid])
  const windows = await source.list_windows()
  assert.equal(windows.length, 2)
  assert.deepEqual(windows.map((item) => item.window), [WINDOW, OTHER])
  assert.equal(windows[1].override_redirect, true)
  const found = await source.meta(WINDOW)
  assert.equal(found.title, 'Terminal')
  assert.equal(await source.meta('desktop-a/1/0x999999'), null)
  assert.equal(await source.can_subscribe(WINDOW), true)
  assert.equal(await source.can_subscribe('desktop-a/1/0x999999'), false)
  const events = []
  source.on('subscribe', (request) => events.push(request))
  const subscribed = await source.subscribe({ window: WINDOW, peer: 'laptop' })
  assert.ok(subscribed.ok)
  assert.equal(subscribed.meta.window, WINDOW)
  assert.equal(source.is_subscribed(WINDOW), true)
  assert.equal(source.is_subscribed(WINDOW, 'laptop'), true)
  assert.equal(source.is_subscribed(WINDOW, 'tablet'), false)
  assert.deepEqual(source.subscribers(WINDOW), ['laptop'])
  assert.equal(events.length, 1)
  const unsubscribed = await source.unsubscribe({ window: WINDOW, peer: 'laptop' })
  assert.ok(unsubscribed.ok)
  assert.equal(source.is_subscribed(WINDOW), false)
  source.set_windows([meta(OTHER)])
  assert.equal((await source.list_windows()).length, 1)
})

await test('source provider overrides plug list/meta/subscribe and report errors as values', async () => {
  const source = create_source({
    list: () => [meta(WINDOW)],
    meta: (window) => (window === WINDOW ? meta(WINDOW) : null),
    subscribe: async (request) => ({ ok: true, meta: meta(WINDOW), accepted: request.peer }),
  })
  assert.equal((await source.list_windows()).length, 1)
  assert.equal((await source.meta(WINDOW)).window, WINDOW)
  const subscribed = await source.subscribe({ window: WINDOW, peer: 'laptop' })
  assert.equal(subscribed.accepted, 'laptop')
  assert.equal(source.is_subscribed(WINDOW, 'laptop'), true)
  const failing = create_source({
    windows: [meta()],
    subscribe: async () => {
      throw new Error('capture failed')
    },
  })
  const failed = await failing.subscribe({ window: WINDOW, peer: 'laptop' })
  assert.equal(failed.ok, false)
  assert.ok(failed.errors[0].includes('capture failed'))
})

await test('proxy opens, updates, presents frames and closes without id collisions', async () => {
  const calls = []
  const backend = {
    open: async (request) => {
      calls.push(['open', request.window])
      return { ok: true }
    },
    update: async (request) => {
      calls.push(['update', request.meta.window])
      return { ok: true }
    },
    present: async (request) => {
      calls.push(['present', request.metadata.serial])
      return { ok: true, ack: true }
    },
    close: async (request) => {
      calls.push(['close', request.window])
      return { ok: true }
    },
  }
  const proxy = create_proxy({ backend })
  assert.equal((await proxy.open({})).ok, false)
  assert.equal((await proxy.open({ window: WINDOW, meta: { window: 'bad' } })).ok, false)
  assert.ok((await proxy.open({ window: WINDOW, meta: meta(), peer: 'laptop' })).ok)
  assert.ok(
    (await proxy.open({
      window: OTHER,
      meta: meta(OTHER, { override_redirect: true, transient_for: WINDOW, parent: WINDOW }),
      peer: 'laptop',
    })).ok,
  )
  assert.equal(proxy.list().length, 2)
  assert.equal(proxy.get(OTHER).meta.override_redirect, true)
  assert.equal(proxy.get(OTHER).meta.transient_for, WINDOW)
  assert.equal(proxy.get(OTHER).meta.parent, WINDOW)
  const updated = await proxy.update({ meta: meta(WINDOW, { title: 'Renamed' }) })
  assert.ok(updated.ok)
  assert.equal(proxy.get(WINDOW).meta.title, 'Renamed')
  assert.equal((await proxy.update({ meta: meta('desktop-a/1/0x999') })).ok, false)
  const message = frame({ window: WINDOW, serial: 4, width: 2, height: 2, full: true, payload: new Uint8Array(16) })
  const presented = await proxy.present(message)
  assert.equal(presented.ok, true)
  assert.equal(presented.ack, true)
  assert.equal(proxy.get(WINDOW).frames, 1)
  assert.equal(proxy.get(WINDOW).serial, 4)
  assert.equal(proxy.get(WINDOW).last_frame.bytes, 16)
  assert.equal(proxy.get(OTHER).frames, 0)
  assert.equal(
    (await proxy.present(
      frame({ window: 'desktop-a/1/0x999', serial: 1, width: 1, height: 1, full: true, payload: new Uint8Array(4) }),
    )).ok,
    false,
  )
  assert.ok((await proxy.close({ window: WINDOW })).ok)
  assert.equal(proxy.get(WINDOW), null)
  assert.equal(proxy.list().length, 1)
  assert.deepEqual(calls.map((call) => call[0]), ['open', 'open', 'update', 'present', 'close'])
  const rejecting = create_proxy({ backend: { present: async () => ({ ok: false, errors: ['paint failed'] }) } })
  await rejecting.open({ window: WINDOW, meta: meta() })
  const failed_present = await rejecting.present(message)
  assert.equal(failed_present.ok, false)
  assert.ok(failed_present.errors[0].includes('paint failed'))
})

await test('input validates protocol shapes, records injected events and propagates adapter errors', async () => {
  const input = create_input()
  const ok = await input.inject({ kind: 'motion', window: WINDOW, x: 1, y: 2 })
  assert.ok(ok.ok)
  assert.equal(ok.stubbed, true)
  assert.equal(input.injected().length, 1)
  assert.equal((await input.inject({ kind: 'motion', window: 'bad', x: 1, y: 2 })).ok, false)
  assert.equal((await input.inject({ kind: 'scroll', window: WINDOW, dx: 0, dy: 1 })).ok, true)
  assert.equal(input.injected().length, 2)
  const seen = []
  const custom = create_input({
    adapter: {
      inject: (metadata) => {
        seen.push(metadata)
        return { ok: true }
      },
    },
  })
  assert.equal((await custom.inject({ kind: 'focus', window: WINDOW, focused: true })).stubbed, false)
  assert.equal(seen[0].focused, true)
  const rejecting = create_input({ adapter: { inject: async () => ({ ok: false, errors: ['no virtual master'] }) } })
  const rejected = await rejecting.inject({ kind: 'key', window: WINDOW, keysym: 0x61, pressed: true })
  assert.equal(rejected.ok, false)
  assert.equal(rejecting.injected().length, 0)
  const throwing = create_input({
    adapter: {
      inject: () => {
        throw new Error('xtest failed')
      },
    },
  })
  const thrown = await throwing.inject({ kind: 'button', window: WINDOW, button: 1, pressed: false })
  assert.equal(thrown.ok, false)
  assert.ok(thrown.errors[0].includes('xtest failed'))
  input.clear()
  assert.equal(input.injected().length, 0)
})

await test('clipboard service keeps opt-in, mimes, size caps and events', () => {
  const service = create_clipboard_service({ max_bytes: 8 })
  const events = []
  for (const name of ['local', 'offer', 'request', 'data']) service.on(name, (value) => events.push([name, value]))
  assert.equal(service.on_offer({ peer: 'laptop', selection: 'CLIPBOARD', mimes: ['UTF8_STRING'] }).ok, false)
  assert.ok(service.allow_peer('laptop', true).ok)
  assert.equal(service.peer_allowed('laptop'), true)
  const offered = service.on_offer({ peer: 'laptop', selection: 'CLIPBOARD', mimes: ['UTF8_STRING'] })
  assert.ok(offered.ok)
  assert.deepEqual(service.offers().CLIPBOARD, ['UTF8_STRING'])
  const local = service.set_local_text({ selection: 'CLIPBOARD', mime: 'UTF8_STRING', text: 'hello' })
  assert.ok(local.ok)
  assert.equal(service.text('CLIPBOARD'), 'hello')
  assert.deepEqual(service.offer('CLIPBOARD').mimes, ['UTF8_STRING'])
  assert.equal(service.set_local_text({ text: '123456789' }).ok, false)
  const request = service.on_request({ peer: 'laptop', selection: 'CLIPBOARD', mime: 'UTF8_STRING' })
  assert.ok(request.ok)
  assert.equal(request.data, 'hello')
  assert.equal(service.on_request({ peer: 'laptop', selection: 'CLIPBOARD', mime: 'STRING' }).ok, false)
  assert.equal(service.on_request({ peer: 'ghost', selection: 'CLIPBOARD', mime: 'UTF8_STRING' }).ok, false)
  const data = service.on_data({ peer: 'laptop', selection: 'PRIMARY', mime: 'UTF8_STRING', data: 'from-b' })
  assert.ok(data.ok)
  assert.equal(service.text('PRIMARY'), 'from-b')
  assert.equal(service.on_data({ peer: 'ghost', selection: 'PRIMARY', mime: 'UTF8_STRING', data: 'x' }).ok, false)
  assert.ok(events.some(([name]) => name === 'local'))
  assert.ok(events.some(([name]) => name === 'offer'))
  assert.ok(events.some(([name]) => name === 'request'))
  assert.ok(events.some(([name]) => name === 'data'))
  const disabled = create_clipboard_service({ allow: false })
  assert.equal(disabled.set_local_text({ text: 'x' }).ok, false)
})

await test('peer apply_subscribe/apply_unsubscribe update state without emitting', () => {
  const sent = []
  const peer = create_peer({
    id: 'laptop',
    transport: {
      send: (message) => {
        sent.push(message)
        return null
      },
    },
  })
  const subscribed = apply_subscribe(peer, { window: WINDOW, mode: 'mirror', clipboard: true })
  assert.ok(subscribed.ok)
  assert.equal(sent.length, 0)
  assert.equal(peer.subscriptions.get(WINDOW).clipboard, true)
  assert.equal(apply_subscribe(peer, { window: 'bad' }).ok, false)
  assert.equal(apply_unsubscribe(peer, { window: 'desktop-a/1/0x999' }).ok, false)
  const removed = apply_unsubscribe(peer, { window: WINDOW })
  assert.ok(removed.ok)
  assert.equal(peer.subscriptions.has(WINDOW), false)
  assert.equal(sent.length, 0)
})
