// notify — the stack model, the freedesktop method surface and the toast
// document, driven by a fake bus and a fake popup. No real daemon, no WebKit.

import { test, assert } from 'test:runner'
import {
  CAPABILITIES,
  CLOSE_DISMISSED,
  CLOSE_EXPIRED,
  NOTIFICATIONS_INTERFACE,
  NOTIFICATIONS_NAME,
  NOTIFICATIONS_PATH,
  SERVER_INFORMATION,
  TOAST_WIDTH,
  create_model,
  create_notifications,
  sanitize_markup,
} from '../src/notify/index.js'

const flush = async () => {
  await Promise.resolve()
  await Promise.resolve()
}

let serial = 0

const method = (member, signature, body) => {
  serial += 1
  return {
    type: 'method_call',
    sender: ':1.7',
    path: NOTIFICATIONS_PATH,
    interface: NOTIFICATIONS_INTERFACE,
    member,
    signature,
    body,
    serial,
  }
}

const notify_call = ({
  app_name = 'App',
  replaces_id = 0,
  summary = 'Hi',
  body = 'text',
  actions = [],
  hints = new Map(),
  expire_timeout = 5000,
} = {}) => method('Notify', 'ussssasa{sv}i', [app_name, replaces_id, '', summary, body, actions, hints, expire_timeout])

const fake_bus = (code = 1) => {
  const calls = { request_name: [], release_name: [], on: [], emit: [], send: [] }
  const handlers = []
  return {
    calls,
    async request_name(name, flags) {
      calls.request_name.push([name, flags])
      return { code }
    },
    async release_name(name) {
      calls.release_name.push(name)
      return { code: 1 }
    },
    on(rule, handler) {
      calls.on.push(rule)
      handlers.push(handler)
      return () => {
        const index = handlers.indexOf(handler)
        if (index >= 0) handlers.splice(index, 1)
      }
    },
    emit(message) {
      calls.emit.push(message)
      return 1
    },
    send(fields) {
      calls.send.push(fields)
      return 1
    },
    deliver(message) {
      for (const handler of [...handlers]) handler(message)
    },
  }
}

const fake_popup = () => {
  const opens = []
  const prefetched = []
  let current = null
  return {
    opens,
    prefetched,
    get current() {
      return current
    },
    async prefetch(document, width, height) {
      prefetched.push([document, width, height])
      return true
    },
    async open(box) {
      if (current !== null) current.closed = true
      const record = {
        document: box.document,
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height,
        closed: false,
        updates: [],
        moves: [],
        inbox: [],
      }
      record.handle = {
        async update(document) {
          record.updates.push(document)
          record.document = document
          return true
        },
        async move(next) {
          record.moves.push(next)
          record.x = next.x
          record.y = next.y
          record.width = next.width
          record.height = next.height
          return true
        },
        async poll() {
          return record.inbox.shift() ?? null
        },
        async close() {
          record.closed = true
          return true
        },
      }
      opens.push(record)
      current = record
      return record.handle
    },
  }
}

const fixture = ({ code = 1, clock = 1000, display = { width: 1000, height: 800 }, open_popup = null } = {}) => {
  const bus = fake_bus(code)
  const popup = fake_popup()
  const state = { clock }
  const service = create_notifications({
    bus,
    open_popup: open_popup ?? (() => popup),
    display,
    now: () => state.clock,
  })
  return { bus, popup, service, state }
}

const replies = (bus) => bus.calls.send.filter((fields) => fields.type === 'method_return')
const last_reply = (bus) => replies(bus)[replies(bus).length - 1]
const signals = (bus, member) => bus.calls.emit.filter((message) => message.member === member)

const send_notify = async (bus, options = {}) => {
  bus.deliver(notify_call(options))
  await flush()
  return last_reply(bus).body[0]
}

test('sanitize_markup keeps the advertised subset and strips everything else', () => {
  const body = '<b>bold</b><i>i</i><u>u</u><a href="https://e.com/?a=1&b=2">link</a><script>alert(1)</script><img src=x onerror=alert(2)>'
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
  assert.deepEqual(model.invoke(record.id, ''), [{ member: 'ActionInvoked', signature: 'us', body: [record.id, 'default'] }])
  assert.deepEqual(model.invoke(record.id, 'reply'), [{ member: 'ActionInvoked', signature: 'us', body: [record.id, 'reply'] }])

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
  assert.deepEqual(bus.calls.on, [{ type: 'method_call', path: NOTIFICATIONS_PATH, interface: NOTIFICATIONS_INTERFACE }])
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
    open_popup: () => ({ async open() { return null } }),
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
