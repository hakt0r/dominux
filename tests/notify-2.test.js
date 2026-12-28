// notify — the stack model, the freedesktop method surface and the toast
// document, driven by a fake bus and a fake popup. No real daemon, no WebKit.

import { assert, test } from 'test:runner'
import {
  CAPABILITIES,
  CLOSE_DISMISSED,
  CLOSE_EXPIRED,
  create_notifications,
  NOTIFICATIONS_NAME,
  SERVER_INFORMATION,
  TOAST_WIDTH,
} from '../src/notify/index.js'
import { fake_bus, fixture, flush, last_reply, method, notify_call, send_notify, signals } from './notify-helpers.js'

test('the toast dismiss closes with reason 2', async () => {
  const { bus, popup, service } = fixture()
  await service.start()
  const id = await send_notify(bus)
  await service.pump(1000)
  popup.current.inbox.push({ type: 'action', action: '__dismiss' })
  await service.pump(1000)
  assert.deepEqual(
    signals(bus, 'NotificationClosed').map((message) => message.body),
    [[id, CLOSE_DISMISSED]],
  )
  assert.equal(popup.current.closed, true)
})

test('GetCapabilities and GetServerInformation reply with the advertised bodies', async () => {
  const { bus, service } = fixture()
  await service.start()
  bus.deliver(method('GetCapabilities', '', []))
  await flush()
  assert.equal(last_reply(bus).signature, 'as')
  assert.deepEqual(last_reply(bus).body, [[...CAPABILITIES]])
  assert.deepEqual(CAPABILITIES, ['body', 'body-markup', 'actions', 'icon-static', 'persistence', 'replace'])

  bus.deliver(method('GetServerInformation', '', []))
  await flush()
  assert.equal(last_reply(bus).signature, 'ssss')
  assert.deepEqual(last_reply(bus).body, [...SERVER_INFORMATION])
  assert.deepEqual(SERVER_INFORMATION, ['dominux', 'dominux', '0.5', '1.2'])
})

test('body markup is sanitised before it reaches the document', async () => {
  const { bus, popup, service } = fixture()
  await service.start()
  await send_notify(bus, { body: '<b>ok</b><script>bad()</script><a href="javascript:x">no</a>' })
  await service.pump(1000)
  assert.ok(popup.current.document.includes('<b>ok</b>'))
  assert.ok(!popup.current.document.includes('<script>bad()'))
  assert.ok(!popup.current.document.includes('javascript:'))
})

test('a hostile summary is escaped, never injected as HTML', async () => {
  const { bus, popup, service } = fixture()
  await service.start()
  await send_notify(bus, { summary: '<img src=x onerror="alert(1)">' })
  await service.pump(1000)
  assert.ok(popup.current.document.includes('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;'))
  assert.ok(!popup.current.document.includes('<img src=x'))
})

test('the toast opens top-right and a newer notification reuses the window', async () => {
  const { bus, popup, service } = fixture({ display: { width: 1000, height: 800 } })
  await service.start()
  await send_notify(bus, { summary: 'one' })
  await service.pump(1000)
  const first = popup.opens[0]
  assert.equal(popup.opens.length, 1)
  assert.equal(first.x, 1000 - TOAST_WIDTH - 12)
  assert.equal(first.y, 12)
  assert.equal(first.width, TOAST_WIDTH)
  assert.ok(first.height > 0)
  assert.ok(first.document.includes('one'))
  assert.equal(popup.prefetched.length, 1)
  assert.equal(popup.prefetched[0][0], first.document)

  await send_notify(bus, { summary: 'two' })
  await service.pump(1000)
  assert.equal(popup.opens.length, 1, 'the resident toast is updated, not reopened')
  assert.equal(first.closed, false)
  assert.equal(first.x, 1000 - TOAST_WIDTH - 12)
  assert.equal(first.y, 12)
  assert.ok(first.document.includes('two'))
  assert.ok(!first.document.includes('>one<'))
  assert.equal(popup.prefetched.length, 1, 'an update does not queue a hidden render')
})

test('pump expires by timeout and emits reason 1', async () => {
  const { bus, popup, service, state } = fixture()
  await service.start()
  const id = await send_notify(bus, { expire_timeout: 0 })
  await service.pump(1000)
  assert.ok(popup.current !== null)

  await service.pump(5999)
  assert.equal(signals(bus, 'NotificationClosed').length, 0)
  state.clock = 6000
  await service.pump(6000)
  assert.deepEqual(
    signals(bus, 'NotificationClosed').map((message) => message.body),
    [[id, CLOSE_EXPIRED]],
  )
  assert.equal(popup.current.closed, true)
})

test('an expire_timeout of -1 never expires', async () => {
  const { bus, popup, service, state } = fixture()
  await service.start()
  await send_notify(bus, { expire_timeout: -1 })
  await service.pump(1000)
  state.clock = 10_000_000
  await service.pump(10_000_000)
  assert.equal(signals(bus, 'NotificationClosed').length, 0)
  assert.equal(popup.current.closed, false)
})

test('a taken name leaves the service inert', async () => {
  const { bus, popup, service } = fixture({ code: 3 })
  assert.deepEqual(await service.start(), { code: 3 })
  bus.deliver(notify_call())
  await flush()
  assert.equal(bus.calls.send.length, 0)
  assert.equal(await service.pump(1000), 0)
  assert.equal(popup.opens.length, 0)
  assert.deepEqual(bus.calls.on, [])
})

test('an unavailable popup never rejects Notify and the queue keeps working', async () => {
  const bus = fake_bus()
  const service = create_notifications({
    bus,
    open_popup: () => ({
      async open() {
        return null
      },
    }),
    display: { width: 800, height: 600 },
  })
  await service.start()
  assert.equal(await send_notify(bus), 1)
  assert.equal(last_reply(bus).body[0], 1)
  assert.equal(await service.pump(1000), 0)
  assert.equal(await send_notify(bus, { summary: 'still' }), 2)
  assert.equal(last_reply(bus).signature, 'u')
})

test('a throwing popup stays a value', async () => {
  const bus = fake_bus()
  const service = create_notifications({
    bus,
    open_popup: () => ({
      async open() {
        throw new Error('window gone')
      },
    }),
  })
  await service.start()
  assert.equal(await send_notify(bus), 1)
  assert.equal(await service.pump(1000), 0)
})

test('stop unsubscribes, releases the name and closes the toast', async () => {
  const { bus, popup, service } = fixture()
  await service.start()
  await send_notify(bus)
  await service.pump(1000)
  await service.stop()
  assert.deepEqual(bus.calls.release_name, [NOTIFICATIONS_NAME])
  assert.equal(popup.current.closed, true)
  bus.deliver(notify_call())
  await flush()
  assert.equal(bus.calls.send.filter((fields) => fields.type === 'method_return').length, 1)
})
