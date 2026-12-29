// notify provider — the notification server as a tray provider: element badges,
// summary/unread/seq, the centre menu shape, prompt forms and ask() resolution.
// A fake bus and popup keep it off D-Bus and WebKit.

import { assert, test } from 'test:runner'
import { card, fixture, labels, rows, send_notify, signals } from './notify-provider-helpers.js'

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
  assert.equal(model.footer, undefined)
  assert.equal(model.width, 340)
  assert.deepEqual(model.sections[0], { title: '', items: [card({ trailing: 'Reply' })] })
  assert.deepEqual(rows(model).slice(-1), [
    {
      kind: 'action',
      action: 'notify:dismiss-all',
      name: '',
      label: 'Dismiss all',
      detail: '1 notification',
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
    ['notify:action:1:reply', 'Reply'],
    ['notify:action:1:default', 'Open'],
    ['notify:dismiss:1', 'Dismiss'],
  ])
  assert.equal(context.items[0].icon, '󰗽')
  assert.equal(context.items[3].tone, 'dim')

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
    ['action', `notify:dismiss:${id}`, '', 'Cancel'],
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

test('the prompt cancel row dismisses the prompt and resolves null', async () => {
  const { service, provider } = fixture()
  await service.start()
  const pending = service.ask({ title: 'Pair', label: 'PIN', secret: true })
  const form = provider.menu().sections.find((entry) => entry.title === 'PIN')
  const cancel = form.items.find((entry) => entry.action === 'notify:dismiss:1')
  assert.equal(cancel.label, 'Cancel')
  await provider.act('notify:dismiss:1')
  assert.equal(await pending, null)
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
