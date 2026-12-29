// notify provider — the notification server as a tray provider: element badges,
// summary/unread/seq, the centre menu shape, prompt forms and ask() resolution.
// A fake bus and popup keep it off D-Bus and WebKit.

import { assert, test } from 'test:runner'
import { centre_document, toast_document } from '../src/notify/index.js'
import { TOAST_GAP, TOAST_WIDTH } from '../src/notify/kit.js'
import { fixture, labels, rows, send_notify, signals } from './notify-provider-helpers.js'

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

test('a bar inset pushes the toast and the centre below the bar', async () => {
  const display = { width: 1000, height: 800 }
  const { bus, service, popup } = fixture({ display, top_inset: 61 })
  await service.start()
  await send_notify(bus, { summary: 'One', expire_timeout: -1 })
  await service.pump(1000)
  assert.equal(popup.opens[0].y, 61 + TOAST_GAP)
  await service.toggle_centre()
  const moved = popup.current.moves.at(-1)
  assert.equal(moved.y, 61 + TOAST_GAP - 8, 'the centre panel starts one gap below the bar')
  assert.equal(moved.x + moved.width, display.width, 'the centre is right-aligned and unclipped')
  assert.ok(moved.x >= 0, 'the centre stays on the output')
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
