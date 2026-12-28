// notify provider — the notification server as a tray provider: element badges,
// summary/unread/seq, the centre menu shape, prompt forms and ask() resolution.
// A fake bus and popup keep it off D-Bus and WebKit.

import { test, assert } from 'test:runner'
import {
  NOTIFICATIONS_INTERFACE,
  NOTIFICATIONS_PATH,
  centre_document,
  create_notifications,
  toast_document,
} from '../src/notify/index.js'
import { TOAST_GAP, TOAST_WIDTH } from '../src/notify/kit.js'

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
  app_name = 'Mail',
  replaces_id = 0,
  summary = 'Hello',
  body = 'body',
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

const fixture = ({ code = 1, clock = 1000, busy = () => false, display = { width: 1000, height: 800 } } = {}) => {
  const bus = fake_bus(code)
  const popup = fake_popup()
  const state = { clock }
  const service = create_notifications({
    bus,
    open_popup: () => popup,
    display,
    now: () => state.clock,
    busy,
  })
  return { bus, popup, service, state, provider: service.provider() }
}

const replies = (bus) => bus.calls.send.filter((fields) => fields.type === 'method_return')
const last_reply = (bus) => replies(bus)[replies(bus).length - 1]
const signals = (bus, member) => bus.calls.emit.filter((message) => message.member === member)

const send_notify = async (bus, options = {}) => {
  bus.deliver(notify_call(options))
  await flush()
  return last_reply(bus).body[0]
}

const rows = (model) => model.sections.flatMap((entry) => entry.items)
const labels = (model) => rows(model).map((entry) => entry.label)

const card = (overrides = {}) => ({
  kind: 'action',
  action: 'notify:open:1',
  name: '',
  label: 'Hello',
  detail: 'Mail · now',
  icon: 'M',
  trailing: '',
  more: 'notify:context:1',
  value: null,
  options: [],
  tone: 'text',
  checked: null,
  disabled: false,
  ...overrides,
})

test('the provider element carries the bell, badge, pulse and unread tone', async () => {
  const { bus, service, provider } = fixture()
  await service.start()
  assert.equal(provider.id, 'notify')
  assert.equal(provider.title, 'Notifications')
  assert.equal(provider.icon, '󰂚')
  assert.deepEqual(provider.element(), {
    text: '󰂚',
    tone: 'text',
    title: 'Notifications',
    level: null,
    levels: null,
    badge: 0,
    pulse: false,
  })

  await send_notify(bus)
  assert.deepEqual(provider.element(), {
    text: '󰂚',
    tone: 'warn',
    title: '1 active · 1 unread',
    level: null,
    levels: null,
    badge: 1,
    pulse: true,
  })

  service.mark_seen()
  assert.equal(provider.element().tone, 'text')
  assert.equal(provider.element().pulse, true)
  assert.equal(service.summary().unread, 0)
})

test('summary tracks count, unread, seq and the latest message', async () => {
  const { bus, service } = fixture()
  await service.start()
  assert.deepEqual(service.summary(), { count: 0, unread: 0, seq: 0, latest: null })

  await send_notify(bus, { summary: 'One', body: '<b>hi</b> & bye' })
  assert.deepEqual(service.summary(), {
    count: 1,
    unread: 1,
    seq: 1,
    latest: { id: 1, app: 'Mail', summary: 'One', body: 'hi & bye', tone: 'text' },
  })

  await send_notify(bus, { summary: 'Two' })
  const summary = service.summary()
  assert.equal(summary.seq, 2)
  assert.equal(summary.unread, 2)
  assert.equal(summary.latest.summary, 'Two')

  service.mark_seen()
  assert.equal(service.summary().unread, 0)
  assert.equal(service.summary().seq, 2)
})

test('unread survives expiry but latest follows the live stack', async () => {
  const { bus, service, provider, state } = fixture()
  await service.start()
  await send_notify(bus, { expire_timeout: 250 })

  state.clock = 1250
  await service.pump(1250)
  const summary = service.summary()
  assert.equal(summary.count, 0)
  assert.equal(summary.unread, 1)
  assert.equal(summary.latest, null)
  assert.equal(provider.element().badge, 0)
  assert.equal(provider.element().pulse, true)
  assert.equal(provider.element().tone, 'warn')

  service.mark_seen()
  assert.equal(provider.element().pulse, false)
})

test('a critical urgency hint turns the element bad', async () => {
  const { bus, service, provider } = fixture()
  await service.start()
  await send_notify(bus, { hints: new Map([['urgency', 2]]) })
  assert.equal(provider.element().tone, 'bad')
  assert.equal(service.summary().latest.tone, 'bad')
})

test('the centre menu is a compact newest-first card list with dismiss all', async () => {
  const { bus, service, provider } = fixture()
  await service.start()
  await send_notify(bus, { summary: 'Hello', actions: ['reply', 'Reply'], expire_timeout: -1 })

  const model = provider.menu()
  assert.equal(model.title, 'Notifications')
  assert.equal(model.subtitle, '1 active · 1 unread')
  assert.equal(model.icon, '󰂚')
  assert.equal(model.footer, '')
  assert.equal(model.width, 340)
  assert.deepEqual(model.sections[0], { title: '', items: [card({ trailing: 'Reply' })] })
  assert.deepEqual(rows(model).slice(-1), [
    {
      kind: 'action',
      action: 'notify:dismiss-all',
      name: '',
      label: 'Dismiss all',
      detail: '',
      icon: '󰆴',
      trailing: '',
      more: '',
      value: null,
      options: [],
      tone: 'dim',
      checked: null,
      disabled: false,
    },
  ])

  for (let index = 2; index <= 6; index += 1) await send_notify(bus, { summary: `n${index}`, expire_timeout: -1 })
  const compact = provider.menu()
  assert.equal(compact.sections[0].items.length, 5)
  assert.deepEqual(compact.sections[0].items.map((entry) => entry.label), ['n6', 'n5', 'n4', 'n3', 'n2'])
})

test('an empty centre still renders a row and no dismiss action', async () => {
  const { service, provider } = fixture()
  const model = provider.menu()
  assert.deepEqual(model.sections.map((entry) => entry.title), [''])
  assert.equal(model.sections[0].items[0].label, 'No notifications')
  assert.ok(labels(model).includes('Dismiss all') === false)
})

test('the context menu exposes Open, Dismiss and the notification actions', async () => {
  const { bus, service, provider } = fixture()
  await service.start()
  await send_notify(bus, { summary: 'Hello', actions: ['reply', 'Reply', 'default', 'Open'], expire_timeout: -1 })
  await provider.act('notify:context:1')

  const context = provider.menu().sections.find((entry) => entry.title === 'Hello')
  assert.deepEqual(context.items.map((entry) => [entry.action, entry.label]), [
    ['notify:open:1', 'Open'],
    ['notify:dismiss:1', 'Dismiss'],
    ['notify:action:1:reply', 'Reply'],
    ['notify:action:1:default', 'Open'],
  ])
  assert.equal(context.items[0].icon, '󰗽')
  assert.equal(context.items[1].tone, 'dim')

  await provider.act('notify:context:1')
  assert.equal(provider.menu().sections.some((entry) => entry.title === 'Hello'), false)
})

test('open invokes the default action and dismisses the card', async () => {
  const { bus, service, provider } = fixture()
  await service.start()
  const id = await send_notify(bus, { summary: 'Hello', actions: ['default', 'Open'], expire_timeout: -1 })

  await provider.act(`notify:open:${id}`)
  assert.deepEqual(signals(bus, 'ActionInvoked').map((message) => message.body), [[id, 'default']])
  assert.equal(service.summary().count, 0)
  assert.equal(service.summary().unread, 1)
})

test('the Actions section appears only for the selected notification', async () => {
  const { bus, service, provider } = fixture()
  await service.start()
  await send_notify(bus, {
    summary: 'Hello',
    body: 'Full <b>text</b>',
    actions: ['reply', 'Reply'],
    expire_timeout: -1,
  })

  assert.equal(provider.menu().sections.some((entry) => entry.title === 'Actions'), false)
  await provider.act('notify:open:1')

  const actions = provider.menu().sections.find((entry) => entry.title === 'Actions')
  assert.deepEqual(actions.items.map((entry) => [entry.kind, entry.label]), [
    ['label', 'Full text'],
    ['action', 'Reply'],
    ['action', 'Dismiss'],
  ])
  assert.equal(actions.items[1].action, 'notify:action:1:reply')
  assert.equal(actions.items[2].action, 'notify:dismiss:1')

  await provider.act('notify:open:1')
  assert.equal(provider.menu().sections.some((entry) => entry.title === 'Actions'), false)
})

test('a hinted prompt renders an input form and submit emits the action', async () => {
  const { bus, service, provider } = fixture()
  await service.start()
  const hints = new Map([['dominux.prompt', { label: 'PIN', secret: true }]])
  const id = await send_notify(bus, {
    summary: 'Unlock',
    body: 'Enter the PIN',
    actions: ['default', 'Unlock'],
    hints,
    expire_timeout: -1,
  })

  const form = provider.menu().sections.find((entry) => entry.title === 'PIN')
  assert.deepEqual(form.items.map((entry) => [entry.kind, entry.action, entry.name, entry.label]), [
    ['secret', '', 'PIN', 'PIN'],
    ['action', `notify:submit:${id}`, '', 'Submit'],
  ])

  await provider.act(`notify:submit:${id}`, { PIN: '1234' })
  assert.deepEqual(signals(bus, 'ActionInvoked').map((message) => message.body), [[id, 'default']])
  assert.deepEqual(signals(bus, 'NotificationClosed').map((message) => message.body), [[id, 2]])
  assert.equal(service.summary().count, 0)
})

test('the centre submit resolves an ask prompt with the form fields', async () => {
  const { service, provider } = fixture()
  await service.start()
  const pending = service.ask({ title: 'Pair', label: 'PIN', secret: true })

  const form = provider.menu().sections.find((entry) => entry.title === 'PIN')
  assert.equal(form.items[0].kind, 'secret')
  assert.equal(form.items[0].name, 'PIN')

  await provider.act('notify:submit:1', { PIN: '4321' })
  assert.deepEqual(await pending, { PIN: '4321' })
  assert.equal(service.summary().count, 0)
})

test('notify:seen clears unread and dismiss removes one card', async () => {
  const { bus, service, provider } = fixture()
  await service.start()
  await send_notify(bus, { summary: 'one', expire_timeout: -1 })
  await send_notify(bus, { summary: 'two', expire_timeout: -1 })
  assert.equal(service.summary().unread, 2)

  await provider.act('notify:seen')
  assert.equal(service.summary().unread, 0)
  await provider.act('notify:dismiss:2')
  assert.deepEqual(provider.menu().sections[0].items.map((entry) => entry.label), ['one'])
})

test('ask renders a password dialog and resolves the submitted fields', async () => {
  const { service, popup } = fixture()
  await service.start()

  const pending = service.ask({
    title: 'Pair',
    app: 'Bluetooth',
    body: 'Enter the PIN',
    label: 'PIN',
    secret: true,
    actions: [{ key: 'default', label: 'Pair' }, { key: 'cancel', label: 'Cancel' }],
    tone: 'warn',
  })
  await service.pump(1000)

  const record = popup.current
  assert.ok(record.document.includes('type="password"'))
  assert.ok(record.document.includes('data-field="PIN"'))
  assert.ok(record.document.includes('>Pair<'))
  assert.ok(record.document.includes('notify:submit:1'))
  assert.deepEqual(service.summary(), {
    count: 1,
    unread: 0,
    seq: 0,
    latest: { id: 1, app: 'Bluetooth', summary: 'Pair', body: 'Enter the PIN', tone: 'warn' },
  })

  record.inbox.push({ type: 'action', action: 'notify:submit:1', fields: { PIN: '1234' } })
  await service.pump(1000)
  assert.deepEqual(await pending, { PIN: '1234' })
  assert.equal(service.summary().count, 0)
})

test('ask resolves null on cancel and on stop', async () => {
  const { service, popup } = fixture()
  await service.start()

  const pending = service.ask({ title: 'Confirm', label: 'Name' })
  await service.pump(1000)
  popup.current.inbox.push({ type: 'dismiss' })
  await service.pump(1000)
  assert.equal(await pending, null)

  const stopped = service.ask({ title: 'Again', label: 'Name' })
  await service.pump(1000)
  await service.stop()
  assert.equal(await stopped, null)
})

test('close_all dismisses every live notification and reports the count', async () => {
  const { bus, service } = fixture()
  await service.start()
  await send_notify(bus, { expire_timeout: -1 })
  await send_notify(bus, { expire_timeout: -1 })

  assert.equal(service.close_all(), 2)
  assert.equal(service.summary().count, 0)
  assert.equal(signals(bus, 'NotificationClosed').length, 2)
  assert.equal(service.summary().unread, 2)
  assert.equal(service.close_all(), 0)
})

test('unknown provider actions are errors as values and show as a bad row', async () => {
  const { service, provider } = fixture()
  await service.start()
  const result = await provider.act('notify:bogus')
  assert.equal(result, true)
  const failure = rows(provider.menu()).find((entry) => entry.tone === 'bad')
  assert.equal(failure.label, 'unknown action: notify:bogus')
  assert.equal(failure.kind, 'label')
})

test('the centre document reuses the tray scroll and never the page scrollbar', () => {
  const { service, provider } = fixture()
  const document = centre_document(provider.menu(), {})
  assert.ok(document.includes('main::-webkit-scrollbar'))
  assert.ok(document.includes('overflow:hidden'))
  assert.ok(document.includes('<main>'))
  assert.ok(document.includes('Dismiss all') === false)
  assert.equal(service.summary().count, 0)
})

test('a toast is placed on its panel output, not on the root', async () => {
  const display = { x: 1920, y: 0, width: 1680, height: 1050 }
  const { bus, service, popup } = fixture({ display })
  await service.start()
  await send_notify(bus, { expire_timeout: 5000 })
  await service.pump(1000)
  const opened = popup.opens[0]
  assert.equal(opened.x, display.x + display.width - TOAST_WIDTH - TOAST_GAP)
  assert.equal(opened.y, display.y + TOAST_GAP)
})

test('set_display re-anchors and rescales the toast on another output', async () => {
  const first = { x: 0, y: 0, width: 1000, height: 800 }
  const second = { x: 1920, y: 0, width: 1680, height: 1050 }
  const { bus, service, popup } = fixture({ display: first })
  await service.start()
  await send_notify(bus, { summary: 'One', expire_timeout: 5000 })
  await service.pump(1000)
  const opened = popup.opens[0]
  assert.equal(opened.x, 1000 - TOAST_WIDTH - 12)
  const geometry = service.set_display(second, 2000)
  assert.deepEqual(geometry, { x: 1920, y: 0, width: 1680, height: 1050, milli: 2000 })
  await service.pump(1000)
  const moved = opened.moves.at(-1)
  assert.equal(moved.x, 1920 + Math.round((1680 / 2 - 320 - 12) * 2))
  assert.equal(moved.y, 24)
  assert.equal(moved.width, Math.round(320 * 2))
  service.set_display(first, 1000)
  assert.equal(service.geometry().milli, 1000)
})

test('the toast document is not rewritten as the clock advances', async () => {
  const { bus, service, popup, state } = fixture()
  await service.start()
  await send_notify(bus, { expire_timeout: 5000 })
  await service.pump(1000)

  const record = popup.current
  assert.equal(popup.opens.length, 1)
  assert.equal(record.updates.length, 0)

  state.clock = 2000
  await service.pump(2000)
  state.clock = 3000
  await service.pump(3000)
  assert.equal(popup.opens.length, 1)
  assert.equal(record.updates.length, 0)
  assert.ok(record.document.includes('Hello'))
})

test('toggle_centre renders the centre in the same window and clears unread', async () => {
  const { bus, service, popup } = fixture()
  await service.start()
  await send_notify(bus, { summary: 'Build finished', expire_timeout: -1 })
  await service.pump(1000)
  const record = popup.current
  assert.equal(service.centre_open, false)

  assert.equal(await service.toggle_centre(), true)
  assert.equal(service.centre_open, true)
  assert.equal(popup.opens.length, 1, 'the centre updates the toast window in place')
  assert.ok(record.document.includes('<main>'))
  assert.ok(record.document.includes('Build finished'))
  assert.ok(record.document.includes('Dismiss all'))
  assert.ok(!record.document.includes('class="toast"'))
  assert.equal(service.summary().unread, 0)

  assert.equal(await service.toggle_centre(), false)
  assert.equal(service.centre_open, false)
  assert.equal(record.closed, true)
})

test('busy suppresses the toast until the menu host releases the popup', async () => {
  let busy = true
  const { bus, service, popup } = fixture({ busy: () => busy })
  await service.start()
  await send_notify(bus, { expire_timeout: -1 })

  await service.pump(1000)
  assert.equal(popup.opens.length, 0)
  assert.equal(service.summary().count, 1)

  busy = false
  await service.pump(1000)
  assert.equal(popup.opens.length, 1)
  assert.ok(popup.current.document.includes('Hello'))
})

test('a notification arriving while the centre is open updates the centre', async () => {
  const { bus, service, popup } = fixture()
  await service.start()
  await send_notify(bus, { summary: 'First', expire_timeout: -1 })
  await service.pump(1000)
  await service.toggle_centre()

  await send_notify(bus, { summary: 'Second', expire_timeout: -1 })
  await service.pump(1000)
  assert.equal(service.centre_open, true)
  assert.equal(popup.opens.length, 1)
  assert.ok(popup.current.document.includes('First'))
  assert.ok(popup.current.document.includes('Second'))
  assert.ok(!popup.current.document.includes('class="toast"'))
})

test('centre actions keep the centre open and re-render in place', async () => {
  const { bus, service, popup } = fixture()
  await service.start()
  await send_notify(bus, { summary: 'One', expire_timeout: -1 })
  await send_notify(bus, { summary: 'Two', expire_timeout: -1 })
  await service.pump(1000)
  await service.toggle_centre()

  popup.current.inbox.push({ type: 'action', action: 'notify:dismiss:2' })
  await service.pump(1000)
  assert.equal(service.centre_open, true)
  assert.equal(popup.current.closed, false)
  assert.ok(!popup.current.document.includes('Two'))
  assert.ok(popup.current.document.includes('One'))

  popup.current.inbox.push({ type: 'action', action: 'notify:dismiss-all' })
  await service.pump(1000)
  assert.equal(service.centre_open, true)
  assert.ok(popup.current.document.includes('No notifications'))

  popup.current.inbox.push({ type: 'dismiss' })
  await service.pump(1000)
  assert.equal(service.centre_open, false)
  assert.equal(popup.current.closed, true)
})

test('hostile text and prompt labels are escaped, never injected', async () => {
  const { bus, service, provider, popup } = fixture()
  await service.start()
  await send_notify(bus, {
    summary: '<img src=x onerror="alert(1)">',
    app_name: '<b>evil</b>',
    body: '<script>bad()</script><a href="javascript:x">no</a>',
    expire_timeout: -1,
  })
  const document = centre_document(provider.menu(), {})
  assert.ok(!document.includes('<img src=x'))
  assert.ok(!document.includes('<script>bad()'))
  assert.ok(!document.includes('javascript:'))

  await service.pump(1000)
  assert.ok(!popup.current.document.includes('<img src=x'))
  assert.ok(popup.current.document.includes('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;'))

  service.ask({ title: 'Prompt', label: '<script>alert(2)</script>' })
  await service.pump(1000)
  assert.ok(!popup.current.document.includes('<script>alert(2)'))
  assert.ok(popup.current.document.includes('&lt;script&gt;alert(2)&lt;/script&gt;'))
})

test('body text is capped before it reaches the summary', async () => {
  const { bus, service } = fixture()
  await service.start()
  const body = `${'x'.repeat(5000)}\n${Array.from({ length: 30 }, (_, index) => `line${index}`).join('\n')}`
  await send_notify(bus, { body })
  const latest = service.summary().latest
  assert.ok(latest.body.length <= 160)
  const document = toast_document({ ...service.summary().latest, prompt: null, app_name: 'Mail', actions: [] }, {})
  assert.ok(!document.includes('line29'))
})
