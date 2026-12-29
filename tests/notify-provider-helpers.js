// notify provider — the notification server as a tray provider: element badges,
// summary/unread/seq, the centre menu shape, prompt forms and ask() resolution.
// A fake bus and popup keep it off D-Bus and WebKit.

import { create_notifications, NOTIFICATIONS_INTERFACE, NOTIFICATIONS_PATH } from '../src/notify/index.js'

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

const fixture = ({
  code = 1,
  clock = 1000,
  busy = () => false,
  display = { width: 1000, height: 800 },
  top_inset = 0,
} = {}) => {
  const bus = fake_bus(code)
  const popup = fake_popup()
  const state = { clock }
  const service = create_notifications({
    bus,
    open_popup: () => popup,
    display,
    top_inset,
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

export {
  card,
  fake_bus,
  fake_popup,
  fixture,
  flush,
  labels,
  last_reply,
  method,
  notify_call,
  replies,
  rows,
  send_notify,
  serial,
  signals,
}
