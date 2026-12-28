// tray-workers — the isolated sni and notify services: control sockets over
// ctx.listen/standalone, state pushes, commands, icons, capabilities and
// multi-output notification placement, all with fake buses and fake popups.

import { mkdir, remove } from 'rt:io'

let counter = 0
const roots = []
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const temp_root = async () => {
  const root = `/tmp/dm-tray-worker-${Date.now()}-${counter++}`
  await mkdir(root)
  roots.push(root)
  return root
}

const cleanup = async () => {
  for (const root of roots.splice(0)) await remove(root, { recursive: true }).catch(() => {})
}

const wait_for = async (fn, timeout_ms = 1000) => {
  const deadline = Date.now() + timeout_ms
  while (Date.now() < deadline) {
    if (await Promise.resolve().then(fn).catch(() => false)) return true
    await sleep(2)
  }
  return false
}

const variant = (value, signature = 's') => ({ signature, value })
const props_of = (entries) => new Map(Object.entries(entries).map(([name, value]) => [name, variant(value)]))
const node = (id, entries, children = []) => [
  id,
  props_of(entries),
  children.map((child) => ({ signature: '(ia{sv}av)', value: child })),
]
const LAYOUT = node(0, { 'children-display': 'submenu' }, [node(1, { label: 'One' })])

const fake_sni_bus = ({ owners = new Map(), properties = new Map(), replies = new Map() } = {}) => {
  const calls = []
  const sent = []
  const emitted = []
  const names = []
  const handlers = []
  const gets = new Map()
  const bus = {
    unique_name: ':1.1',
    calls,
    sent,
    emitted,
    names,
    gets,
    async call(request) {
      calls.push(request)
      if (request.member === 'GetNameOwner') {
        const owner = owners.get(request.body?.[0])
        return owner === undefined ? new Error('fake: no owner') : [owner]
      }
      const reply = replies.get(`${request.interface}.${request.member}`)
      return reply === undefined ? new Error(`fake: no reply for ${request.member}`) : reply(request)
    },
    async get_all_properties(request) {
      calls.push({ ...request, member: 'GetAll' })
      gets.set(request.destination, (gets.get(request.destination) ?? 0) + 1)
      const value = properties.get(`${request.destination}${request.path}`)
      return value === undefined ? new Error('fake: no properties') : value
    },
    on(rule, handler) {
      const entry = { rule, handler }
      handlers.push(entry)
      return () => {
        const at = handlers.indexOf(entry)
        if (at >= 0) handlers.splice(at, 1)
      }
    },
    async request_name(name) {
      names.push(name)
      return { code: 1 }
    },
    async release_name(name) {
      names.push(`-${name}`)
      return { code: 1 }
    },
    send(fields) {
      sent.push(fields)
    },
    emit(fields) {
      emitted.push(fields)
    },
    async pump() {
      return 0
    },
    async deliver(message) {
      const full = { type: 'signal', ...message }
      for (const entry of [...handlers]) {
        const rule = entry.rule
        if (rule.type !== undefined && rule.type !== full.type) continue
        if (rule.interface !== undefined && rule.interface !== full.interface) continue
        if (rule.member !== undefined && rule.member !== full.member) continue
        if (rule.path !== undefined && rule.path !== full.path) continue
        const sender = full.sender
        const wanted = rule.sender
        if (wanted !== undefined && String(wanted).startsWith(':') && wanted !== sender) continue
        await entry.handler(full)
      }
    },
  }
  return bus
}

const fake_notify_bus = () => {
  const calls = { request_name: [], release_name: [], on: [], emit: [], send: [] }
  const handlers = []
  let serial = 10
  const bus = {
    calls,
    connected: true,
    async request_name(name) {
      calls.request_name.push(name)
      return { code: 1 }
    },
    async release_name(name) {
      calls.release_name.push(name)
      return { code: 1 }
    },
    on(rule, handler) {
      calls.on.push(rule)
      handlers.push(handler)
      return () => {
        const at = handlers.indexOf(handler)
        if (at >= 0) handlers.splice(at, 1)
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
    async pump() {
      return 0
    },
    deliver(message) {
      for (const handler of [...handlers]) handler(message)
    },
    notify({ app_name = 'Mail', app_icon = '', summary = 'Hi', body = 'Body', hints = new Map(), actions = [] } = {}) {
      serial += 1
      const message = {
        type: 'method_call',
        sender: ':1.7',
        path: '/org/freedesktop/Notifications',
        interface: 'org.freedesktop.Notifications',
        member: 'Notify',
        signature: 'ussssasa{sv}i',
        body: [app_name, 0, app_icon, summary, body, actions, hints, -1],
        serial,
      }
      bus.deliver(message)
      return serial
    },
    reply(serial_id) {
      return calls.send.find((fields) => fields.replySerial === serial_id) ?? null
    },
  }
  return bus
}

const fake_popup = () => {
  const opens = []
  let current = null
  return {
    opens,
    get current() {
      return current
    },
    async prefetch() {
      return true
    },
    async open(box) {
      const record = {
        document: box.document,
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height,
        inbox: [],
        closed: false,
        updates: [],
        moves: [],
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

const item_props = () =>
  props_of({
    Id: 'clipman',
    Title: 'Clipman',
    Status: 'Active',
    IconPixmap: [[1, 1, Uint8Array.from([255, 10, 20, 30])]],
    IconName: '',
    Menu: '/MenuBar',
    ItemIsMenu: false,
    ToolTip: ['', [], 'Clipboard', '2 items'],
  })

const sni_replies = () =>
  new Map([
    ['com.canonical.dbusmenu.AboutToShow', () => [true]],
    ['com.canonical.dbusmenu.GetLayout', () => [1, LAYOUT]],
    ['com.canonical.dbusmenu.Event', () => []],
    ['org.kde.StatusNotifierItem.Activate', () => []],
    ['org.kde.StatusNotifierItem.Scroll', () => []],
  ])

const collect = async (client, expected, timeout_ms = 1000) => {
  const frames = []
  const deadline = Date.now() + timeout_ms
  while (Date.now() < deadline) {
    const result = await client.poll()
    frames.push(...result.frames)
    if (expected(frames)) return frames
    await sleep(2)
  }
  return frames
}

export {
  cleanup,
  collect,
  counter,
  fake_notify_bus,
  fake_popup,
  fake_sni_bus,
  item_props,
  LAYOUT,
  node,
  props_of,
  roots,
  sleep,
  sni_replies,
  temp_root,
  variant,
  wait_for,
}
