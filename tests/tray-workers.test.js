// tray-workers — the isolated sni and notify services: control sockets over
// ctx.listen/standalone, state pushes, commands, icons, capabilities and
// multi-output notification placement, all with fake buses and fake popups.

import { test, assert } from 'test:runner'
import { mkdir, remove, stat } from 'rt:io'
import { start_sni, run_sni } from '../src/subsystems/sni/index.js'
import { start_notify, run_notify } from '../src/subsystems/notify/index.js'
import { create_ipc_client } from '../src/tray/ipc/socket.js'
import { load_backend } from '../src/backend/mesh.js'
import { icon_hash } from '../src/tray/records.js'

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

test('the sni worker owns both watcher names, serves control state, icons and commands', async () => {
  const root = await temp_root()
  const bus = fake_sni_bus({
    properties: new Map([['org.example.Item/StatusNotifierItem', item_props()]]),
    replies: sni_replies(),
  })
  const notices = { ready: 0, status: [] }
  const handle = await start_sni({
    runtime: root,
    ready: () => { notices.ready += 1 },
    status: (value) => notices.status.push(value),
    log: () => {},
  }, { bus, runtime: root, icon_target: 16, milli: 1000 })
  assert.ok(!(handle instanceof Error), handle?.message)
  assert.equal(notices.ready, 1)
  assert.ok(notices.status[0].startsWith('sni ready'))
  assert.equal(handle.status().connected, true)
  assert.deepEqual(bus.names, ['org.freedesktop.StatusNotifierWatcher', 'org.kde.StatusNotifierWatcher'])
  const path = `${root}/sni/control`
  assert.equal((await stat(path)).mode & 0o777, 0o600)

  const client = create_ipc_client({ path })
  assert.equal(await client.open(), null)
  const initial = await collect(client, (frames) => frames.some((frame) => frame.message?.type === 'state'))
  assert.ok(initial.some((frame) => frame.message?.type === 'welcome' && frame.message.service === 'sni'))
  assert.deepEqual(initial.find((frame) => frame.message?.type === 'state').message.items, [])

  await bus.deliver({
    type: 'method_call',
    sender: ':1.7',
    path: '/StatusNotifierWatcher',
    interface: 'org.kde.StatusNotifierWatcher',
    member: 'RegisterStatusNotifierItem',
    body: ['org.example.Item'],
    serial: 60,
  })
  await handle.tick()
  const updated = await collect(client, (frames) =>
    frames.some((frame) => frame.kind === 'binary' && frame.header.type === 'icon') &&
    frames.some((frame) => frame.message?.type === 'state' && frame.message.items.length === 1))
  const binary = updated.find((frame) => frame.kind === 'binary' && frame.header.type === 'icon')
  const icon = { width: 1, height: 1, rgba: Uint8Array.from([10, 20, 30, 255]) }
  assert.equal(binary.header.hash, icon_hash(icon))
  assert.equal(binary.header.width, 1)
  assert.deepEqual([...binary.payload], [10, 20, 30, 255])
  const state = updated.find((frame) => frame.message?.type === 'state' && frame.message.items.length === 1).message
  assert.equal(state.items[0].key, 'org.example.Item:/StatusNotifierItem')
  assert.equal(state.items[0].icon.hash, icon_hash(icon))

  const activated = await client.request({ type: 'icon_activate', key: state.items[0].key, rootX: 100, rootY: 20 })
  assert.equal(activated.ok, true)
  const call = bus.calls.find((request) => request.member === 'Activate')
  assert.deepEqual(call.body, [100, 20])
  assert.equal(await client.request({ type: 'icon_scroll', key: state.items[0].key, delta: -1, orientation: 'vertical' }).then((r) => r.ok), true)
  const menu = await client.request({ type: 'menu_open', key: state.items[0].key })
  assert.equal(menu.ok, true)
  assert.equal(menu.model.sections[0].items[0].label, 'One')
  const summary = await client.request({ type: 'summary' })
  assert.equal(summary.items.length, 1)
  assert.equal((await client.request({ type: 'bogus' })) instanceof Error, true)

  await client.close()
  await handle.close()
  const gone = await stat(path).catch((error) => error)
  assert.ok(gone instanceof Error)
  await cleanup()
})

test('the sni worker survives an absent bus and uses an inherited control fd', async () => {
  const root = await temp_root()
  const path = `${root}/sni/control`
  const ops = await load_backend()
  await mkdir(`${root}/sni`)
  const bound = await ops.listen_unix({ path, mode: 0o600, backlog: 4 })
  assert.ok(!(bound instanceof Error), bound?.message)
  let ready = 0
  const handle = await start_sni({
    runtime: root,
    ready: () => { ready += 1 },
    listen: (name) => (name === 'control' ? bound.fd : null),
    log: () => {},
  }, {
    runtime: root,
    connect_bus: async () => new Error('no bus'),
  })
  assert.ok(!(handle instanceof Error), handle?.message)
  assert.equal(ready, 1)
  assert.equal(handle.status().connected, false)
  assert.equal(handle.server.standalone, false)
  const client = create_ipc_client({ path })
  assert.equal(await client.open(), null)
  const frames = await collect(client, (entries) => entries.some((frame) => frame.message?.type === 'state'))
  assert.deepEqual(frames.find((frame) => frame.message?.type === 'state').message.items, [])
  await client.close()
  await handle.close()
  assert.equal((await stat(path)).mode & 0o777, 0o600)
  await cleanup()
})

test('the sni worker runs until abort, signals ready and cleans its socket', async () => {
  const root = await temp_root()
  const controller = new AbortController()
  const bus = fake_sni_bus()
  let ready = 0
  const running = run_sni({
    runtime: root,
    signal: controller.signal,
    ready: () => { ready += 1 },
    log: () => {},
  }, { bus, runtime: root })
  assert.equal(await wait_for(() => ready === 1), true)
  assert.equal((await stat(`${root}/sni/control`)).mode & 0o777, 0o600)
  controller.abort()
  assert.equal(await running, 0)
  const gone = await stat(`${root}/sni/control`).catch((error) => error)
  assert.ok(gone instanceof Error)
  await cleanup()
})

test('the notify worker pushes state, renders icons and anchors to the bar output', async () => {
  const root = await temp_root()
  const bus = fake_notify_bus()
  const popup = fake_popup()
  const notices = { ready: 0, status: [] }
  const handle = await start_notify({
    runtime: root,
    ready: () => { notices.ready += 1 },
    status: (value) => notices.status.push(value),
    log: () => {},
  }, {
    bus,
    runtime: root,
    open_popup: () => popup,
    now: () => 1000,
    icons: async (name) => (name === 'mail-icon' ? { width: 1, height: 1, rgba: Uint8Array.from([9, 8, 7, 255]) } : null),
    display: { width: 1000, height: 800 },
    milli: 1000,
  })
  assert.ok(!(handle instanceof Error), handle?.message)
  assert.equal(notices.ready, 1)
  assert.ok(notices.status[0].startsWith('notify ready'))
  assert.deepEqual(bus.calls.request_name, ['org.freedesktop.Notifications'])
  const path = `${root}/notify/control`
  assert.equal((await stat(path)).mode & 0o777, 0o600)

  const client = create_ipc_client({ path })
  assert.equal(await client.open(), null)
  const initial = await collect(client, (frames) => frames.some((frame) => frame.message?.type === 'notify_state'))
  assert.ok(initial.some((frame) => frame.message?.type === 'welcome' && frame.message.service === 'notify'))
  assert.equal(initial.find((frame) => frame.message?.type === 'notify_state').message.summary.count, 0)

  const hello = await client.request({
    type: 'hello',
    output: { x: 1920, y: 0, width: 1680, height: 1050 },
    scaleMilli: 1000,
    iconSize: 22,
  })
  assert.equal(hello.ok, true)
  const serial = bus.notify({ app_name: 'Mail', app_icon: 'mail-icon', summary: 'New mail' })
  assert.equal(await wait_for(() => bus.reply(serial) !== null), true)
  assert.equal(bus.reply(serial).signature, 'u')
  await handle.tick()
  const pushed = await collect(client, (frames) =>
    frames.some((frame) => frame.message?.type === 'notify_state' && frame.message.summary.count === 1))
  const state = pushed.find((frame) => frame.message?.type === 'notify_state' && frame.message.summary.count === 1).message
  assert.equal(state.summary.unread, 1)
  assert.equal(state.summary.latest.summary, 'New mail')
  assert.equal(state.centreOpen, false)
  assert.equal(popup.opens.length, 1)
  assert.equal(popup.opens[0].x, 1920 + 1680 - 320 - 12)
  assert.equal(popup.opens[0].y, 12)
  assert.ok(popup.opens[0].document.includes('<img class="app-ico"'))
  assert.ok(popup.opens[0].document.includes('data:image/png;base64,'))

  const clicked = await client.request({ type: 'notify_click', rootX: 10, rootY: 5 })
  assert.equal(clicked.ok, true)
  assert.equal(clicked.result, true)
  await handle.tick()
  const centre = await collect(client, (frames) => frames.some((frame) => frame.message?.type === 'notify_state' && frame.message.centreOpen === true))
  assert.ok(centre.some((frame) => frame.message?.type === 'notify_state' && frame.message.centreOpen === true))
  assert.ok(popup.current.document.includes('<main>'))
  assert.ok(popup.current.document.includes('New mail'))

  const summary = await client.request({ type: 'summary' })
  assert.equal(summary.ok, true)
  assert.ok(summary.capabilities.includes('icon-static'))
  assert.equal(summary.capabilities.includes('body'), true)

  const moved = await client.request({
    type: 'hello',
    output: { x: 0, y: 0, width: 1280, height: 720 },
    scaleMilli: 1000,
  })
  assert.equal(moved.ok, true)
  await client.close()
  await handle.close()
  const gone = await stat(path).catch((error) => error)
  assert.ok(gone instanceof Error)
  await cleanup()
})

test('notify capabilities stay truthful without a popup or icons and actions round-trip', async () => {
  const root = await temp_root()
  const bus = fake_notify_bus()
  const handle = await start_notify({
    runtime: root,
    log: () => {},
  }, {
    bus,
    runtime: root,
    open_popup: null,
    icons: false,
    now: () => 1000,
    display: { width: 800, height: 600 },
  })
  assert.ok(!(handle instanceof Error), handle?.message)
  const path = `${root}/notify/control`
  const client = create_ipc_client({ path })
  assert.equal(await client.open(), null)
  await collect(client, (frames) => frames.some((frame) => frame.message?.type === 'notify_state'))
  const summary = await client.request({ type: 'summary' })
  assert.equal(summary.ok, true)
  assert.equal(summary.capabilities.includes('icon-static'), false)
  assert.equal(summary.capabilities.includes('actions'), true)
  const serial = bus.notify({ summary: 'Quiet', expire_timeout: -1 })
  assert.equal(await wait_for(() => bus.reply(serial) !== null), true)
  await handle.tick()
  const action = await client.request({ type: 'centre_action', action: 'notify:dismiss-all' })
  assert.equal(action.ok, true)
  await handle.tick()
  const summary_after = await client.request({ type: 'summary' })
  assert.equal(summary_after.summary.count, 0)
  await client.close()
  await handle.close()
  await cleanup()
})

test('the notify worker runs until abort and cleans its socket', async () => {
  const root = await temp_root()
  const controller = new AbortController()
  const bus = fake_notify_bus()
  let ready = 0
  const running = run_notify({
    runtime: root,
    signal: controller.signal,
    ready: () => { ready += 1 },
    log: () => {},
  }, { bus, runtime: root, open_popup: () => fake_popup(), now: () => 1000 })
  assert.equal(await wait_for(() => ready === 1), true)
  assert.equal((await stat(`${root}/notify/control`)).mode & 0o777, 0o600)
  controller.abort()
  assert.equal(await running, 0)
  const gone = await stat(`${root}/notify/control`).catch((error) => error)
  assert.ok(gone instanceof Error)
  await cleanup()
})
