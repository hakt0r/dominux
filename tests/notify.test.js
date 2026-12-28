// notify — the stack model, the freedesktop method surface and the toast
// document, driven by a fake bus and a fake popup. No real daemon, no WebKit.

import { assert, test } from 'test:runner'
import {
  CLOSE_DISMISSED,
  CLOSE_EXPIRED,
  create_model,
  NOTIFICATIONS_INTERFACE,
  NOTIFICATIONS_NAME,
  NOTIFICATIONS_PATH,
  sanitize_markup,
} from '../src/notify/index.js'
import { fixture, flush, last_reply, method, replies, send_notify, signals } from './notify-helpers.js'

test('sanitize_markup keeps the advertised subset and strips everything else', () => {
  const body =
    '<b>bold</b><i>i</i><u>u</u><a href="https://e.com/?a=1&b=2">link</a><script>alert(1)</script><img src=x onerror=alert(2)>'
  assert.equal(
    sanitize_markup(body),
    '<b>bold</b><i>i</i><u>u</u><a href="https://e.com/?a=1&amp;b=2">link</a>alert(1)',
  )
  assert.equal(sanitize_markup('<a href="javascript:alert(1)">x</a>'), '<a>x</a>')
  assert.equal(sanitize_markup('a & b < c'), 'a &amp; b &lt; c')
})

test('model adds a stack and replaces by replaces_id in place', () => {
  const model = create_model()
  const first = model.add({ summary: 'one', expire_timeout: -1 }, 100)
  const second = model.add({ summary: 'two', expire_timeout: -1 }, 200)
  assert.equal(first.id, 1)
  assert.equal(second.id, 2)
  assert.equal(model.size, 2)
  assert.equal(model.top().id, 2)

  const replaced = model.add({ replaces_id: first.id, summary: 'uno', expire_timeout: -1 }, 300)
  assert.equal(replaced.id, first.id)
  assert.equal(model.size, 2)
  assert.deepEqual(model.list().map((record) => record.summary), ['two', 'uno'])
  assert.equal(model.top().id, second.id)
  assert.equal(model.get(first.id).summary, 'uno')
})

test('model expires by timeout, server default and never', () => {
  const model = create_model({ default_timeout: 5000 })
  const short = model.add({ expire_timeout: 250 }, 100)
  const never = model.add({ expire_timeout: -1 }, 100)
  const fallback = model.add({ expire_timeout: 0 }, 100)
  assert.equal(short.expires, 350)
  assert.equal(never.expires, null)
  assert.equal(fallback.expires, 5100)
  assert.deepEqual(model.expire(349), [])

  const events = model.expire(350)
  assert.deepEqual(events.map((event) => event.body), [[short.id, CLOSE_EXPIRED]])
  assert.equal(model.get(short.id), null)
  assert.equal(model.get(never.id).id, never.id)
  assert.equal(model.get(fallback.id).id, fallback.id)
})

test('model close and invoke produce the freedesktop signals', () => {
  const model = create_model()
  const record = model.add({ actions: ['default', 'Open', 'reply', 'Reply'] }, 0)
  assert.deepEqual(model.invoke(record.id, ''), [{
    member: 'ActionInvoked',
    signature: 'us',
    body: [record.id, 'default'],
  }])
  assert.deepEqual(model.invoke(record.id, 'reply'), [{
    member: 'ActionInvoked',
    signature: 'us',
    body: [record.id, 'reply'],
  }])

  const plain = model.add({ actions: [] }, 0)
  assert.deepEqual(model.invoke(plain.id, '').map((event) => event.body), [[plain.id, CLOSE_DISMISSED]])
  assert.equal(model.get(plain.id), null)

  assert.deepEqual(model.close(record.id, CLOSE_DISMISSED).map((event) => event.body), [[record.id, CLOSE_DISMISSED]])
  assert.equal(model.get(record.id), null)
  assert.deepEqual(model.close(record.id, CLOSE_DISMISSED), [])
})

test('model tracks unread and seq independently of the live stack', () => {
  const model = create_model()
  model.add({ summary: 'one', expire_timeout: 250 }, 100)
  model.add({ summary: 'two', expire_timeout: -1 }, 150)
  assert.equal(model.seq, 2)
  assert.equal(model.unread, 2)

  assert.equal(model.expire(1000).length, 1)
  assert.equal(model.size, 1)
  assert.equal(model.unread, 2)
  assert.equal(model.mark_seen(), 0)
  assert.equal(model.unread, 0)

  model.add({ summary: 'quiet', local: true, silent: true }, 300)
  assert.equal(model.seq, 2)
  assert.equal(model.unread, 0)
  assert.equal(model.size, 2)
})

test('model caps the body lines and characters and reads prompt hints', () => {
  const model = create_model()
  const record = model.add({ body: `${'x'.repeat(2000)}\n${'y\n'.repeat(20)}` }, 0)
  assert.ok(record.body.length <= 1024)
  assert.ok(record.body.split('\n').length <= 12)

  const prompt = model.add(
    { hints: new Map([['dominux.prompt', { label: 'PIN', secret: true }], ['urgency', 2]]) },
    0,
  )
  assert.deepEqual(prompt.prompt, {
    kind: 'secret',
    name: 'PIN',
    label: 'PIN',
    detail: '',
    submit_label: 'Submit',
    cancel_label: 'Cancel',
    key: 'default',
  })
  assert.equal(prompt.tone, 'bad')
  assert.equal(prompt.urgency, 2)
  assert.equal(model.add({ summary: 'plain' }, 0).prompt, null)
})

test('Notify requests the name and replies with an incrementing id', async () => {
  const { bus, service } = fixture()
  assert.deepEqual(await service.start(), { code: 1 })
  assert.deepEqual(bus.calls.request_name, [[NOTIFICATIONS_NAME, 0]])
  assert.deepEqual(bus.calls.on, [{
    type: 'method_call',
    path: NOTIFICATIONS_PATH,
    interface: NOTIFICATIONS_INTERFACE,
  }])
  assert.equal(await send_notify(bus, { summary: 'one' }), 1)
  assert.equal(await send_notify(bus, { summary: 'two' }), 2)
  assert.equal(last_reply(bus).signature, 'u')
})

test('Notify with replaces_id reuses the id in place', async () => {
  const { bus, popup, service } = fixture()
  await service.start()
  const id = await send_notify(bus, { summary: 'one' })
  const again = await send_notify(bus, { replaces_id: id, summary: 'uno' })
  assert.equal(again, id)
  assert.equal(await send_notify(bus, { summary: 'two' }), 2)
  await service.pump(1000)
  assert.ok(popup.current.document.includes('two'))
})

test('CloseNotification emits reason 2 and removes the toast', async () => {
  const { bus, popup, service } = fixture()
  await service.start()
  const id = await send_notify(bus)
  await service.pump(1000)
  assert.ok(popup.current !== null)

  bus.deliver(method('CloseNotification', 'u', [id]))
  await flush()
  assert.deepEqual(
    signals(bus, 'NotificationClosed').map((message) => message.body),
    [[id, CLOSE_DISMISSED]],
  )
  assert.equal(last_reply(bus).signature, '')
  await service.pump(1000)
  assert.equal(popup.current.closed, true)
})

test('an action message emits ActionInvoked with the key', async () => {
  const { bus, popup, service } = fixture()
  await service.start()
  const id = await send_notify(bus, { actions: ['reply', 'Reply'] })
  await service.pump(1000)
  popup.current.inbox.push({ type: 'action', action: 'reply' })
  await service.pump(1000)
  assert.deepEqual(
    signals(bus, 'ActionInvoked').map((message) => message.body),
    [[id, 'reply']],
  )
})
