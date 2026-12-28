// tray-sni-m1 — full StatusNotifierItem properties, targeted refresh merge,
// icon theme resolution, overlay/attention composition and the dual watcher's
// host registration and owner bookkeeping, all on a fake bus.

import { test, assert } from 'test:runner'
import { create_item, ITEM_PATH } from '../src/tray/sni/item.js'
import { create_watcher, WATCHER_IFACE, WATCHER_PATH } from '../src/tray/sni/watcher.js'
import { create_theme_resolver } from '../src/icon/theme.js'

const variant = (value, signature = 's') => ({ signature, value })
const props_of = (entries) => new Map(Object.entries(entries).map(([name, value]) => [name, variant(value)]))
const argb = (a, r, g, b) => Uint8Array.from([a, r, g, b])
const pixmap = (width, height, pixel) => {
  const bytes = new Uint8Array(width * height * 4)
  for (let at = 0; at < bytes.length; at += 4) bytes.set(pixel, at)
  return [width, height, bytes]
}

const create_bus = ({ owners = new Map(), properties = new Map(), replies = new Map() } = {}) => {
  const calls = []
  const sent = []
  const emitted = []
  const names = []
  const handlers = []
  const gets = new Map()
  const box = { fail: false }
  const bus = {
    unique_name: ':1.1',
    calls,
    sent,
    emitted,
    names,
    gets,
    box,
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
      if (box.fail) return new Error('fake: bus down')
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
        if (entry.rule.interface !== undefined && entry.rule.interface !== full.interface) continue
        if (entry.rule.member !== undefined && entry.rule.member !== full.member) continue
        if (entry.rule.path !== undefined && entry.rule.path !== full.path) continue
        await entry.handler(full)
      }
    },
  }
  return bus
}

const full_props = (extra = {}) =>
  props_of({
    Category: 'Communications',
    Id: 'chat',
    Title: 'Chat',
    Status: 'Active',
    WindowId: 42,
    IconName: 'chat',
    IconThemePath: '/theme',
    IconPixmap: [pixmap(1, 1, argb(255, 255, 0, 0))],
    OverlayIconName: 'badge',
    OverlayIconPixmap: [pixmap(1, 1, argb(255, 0, 0, 255))],
    AttentionIconName: 'flash',
    AttentionIconPixmap: [pixmap(1, 1, argb(255, 0, 255, 0))],
    AttentionMovieName: 'flash.webm',
    ToolTip: ['tip', [pixmap(1, 1, argb(255, 10, 20, 30))], 'Tool title', 'Tool body'],
    Menu: '/MenuBar',
    ItemIsMenu: true,
    XAyatanaLabel: 'Chat label',
    XAyatanaOrderingIndex: 7,
    ...extra,
  })

test('every StatusNotifierItem property lands on the record', async () => {
  const bus = create_bus({ properties: new Map([[`org.example.Item${ITEM_PATH}`, full_props()]]) })
  const entry = create_item({ bus, service: 'org.example.Item' })
  assert.equal(await entry.refresh(), true)
  const record = entry.record()
  assert.equal(record.key, 'org.example.Item:/StatusNotifierItem')
  assert.equal(record.id, 'chat')
  assert.equal(record.title, 'Chat')
  assert.equal(record.status, 'Active')
  assert.equal(record.category, 'Communications')
  assert.equal(record.window_id, 42)
  assert.equal(record.icon_name, 'chat')
  assert.equal(record.icon_theme_path, '/theme')
  assert.equal(record.item_is_menu, true)
  assert.equal(record.menu_available, true)
  assert.equal(record.ordering_index, 7)
  assert.equal(record.x_ayatana_label, 'Chat label')
  assert.equal(record.attention_movie_name, 'flash.webm')
  assert.equal(record.glyph, '')
  assert.deepEqual([...record.icon.rgba], [0, 0, 255, 255], 'overlay is composited over the base')
  assert.deepEqual([...record.attention.rgba], [0, 255, 0, 255])
  assert.deepEqual([...record.overlay.rgba], [0, 0, 255, 255])
  assert.deepEqual(record.tooltip, {
    title: 'Tool title',
    description: 'Tool body',
    icon: { width: 1, height: 1, rgba: Uint8Array.from([10, 20, 30, 255]) },
    icon_name: 'tip',
  })
  assert.equal(record.tooltip_text, 'Tool title · Tool body')
})

test('NeedsAttention composes the attention icon under the overlay', async () => {
  const props = full_props({ Status: 'NeedsAttention' })
  const bus = create_bus({ properties: new Map([[`org.example.Item${ITEM_PATH}`, props]]) })
  const entry = create_item({ bus, service: 'org.example.Item' })
  await entry.refresh()
  const record = entry.record()
  assert.deepEqual([...record.attention.rgba], [0, 255, 0, 255])
  assert.deepEqual([...record.icon.rgba], [0, 0, 255, 255])
  props.set('OverlayIconPixmap', variant([]))
  await entry.refresh('NewOverlayIcon')
  assert.deepEqual([...entry.record().icon.rgba], [0, 255, 0, 255], 'attention shows through without overlay')
})

test('signals invalidate only the icon they name and a failed refresh keeps state', async () => {
  const names = []
  const resolver = {
    async resolve(name) {
      names.push(name)
      return { width: 1, height: 1, rgba: Uint8Array.from([1, 2, 3, 255]) }
    },
  }
  const props = props_of({
    Id: 'app',
    Title: 'App',
    Status: 'Active',
    IconName: 'base-name',
    IconPixmap: [],
    AttentionIconName: 'attn-name',
    AttentionIconPixmap: [],
    OverlayIconName: 'over-name',
    OverlayIconPixmap: [],
    ToolTip: ['tip-name', [], 'T', ''],
  })
  const bus = create_bus({ properties: new Map([[`org.example.Item${ITEM_PATH}`, props]]) })
  const entry = create_item({ bus, service: 'org.example.Item', resolver, target: 16, scale: 1.5, color: '#00ff00' })
  await entry.refresh()
  assert.deepEqual(names.sort(), ['attn-name', 'base-name', 'over-name', 'tip-name'])
  names.length = 0
  props.set('Title', variant('Renamed'))
  await entry.refresh('NewTitle')
  assert.equal(entry.record().title, 'Renamed')
  assert.deepEqual(names, [], 'title changes reuse the cached icons')
  await entry.refresh('NewIcon')
  assert.deepEqual(names, ['base-name'])
  names.length = 0
  await entry.refresh('NewAttentionIcon')
  assert.deepEqual(names, ['attn-name'])
  names.length = 0
  await entry.refresh('NewOverlayIcon')
  assert.deepEqual(names, ['over-name'])
  names.length = 0
  await entry.refresh('NewToolTip')
  assert.deepEqual(names, ['tip-name'])
  names.length = 0
  await entry.refresh('NewIconThemePath')
  assert.equal(names.length, 4)
  bus.box.fail = true
  const before = entry.record()
  const failed = await entry.refresh('NewIcon')
  assert.ok(failed instanceof Error)
  assert.equal(entry.record().title, before.title)
  assert.deepEqual([...entry.record().icon.rgba], [...before.icon.rgba])
})

test('a partial GetAll keeps an icon resolved from IconName', async () => {
  const resolver = {
    async resolve() {
      return { width: 1, height: 1, rgba: Uint8Array.from([9, 8, 7, 255]) }
    },
  }
  const properties = new Map([[`org.example.Item${ITEM_PATH}`, props_of({ Id: 'app', Title: 'App', IconName: 'app', IconPixmap: [] })]]) 
  const bus = create_bus({ properties })
  const entry = create_item({ bus, service: 'org.example.Item', resolver })
  await entry.refresh()
  assert.deepEqual([...entry.record().icon.rgba], [9, 8, 7, 255])
  properties.set(`org.example.Item${ITEM_PATH}`, props_of({ Id: 'app', Title: 'New title', IconPixmap: [] }))
  await entry.refresh()
  assert.equal(entry.record().title, 'New title')
  assert.equal(entry.record().id, 'app')
  assert.equal(entry.record().icon_name, 'app', 'omitted IconName keeps the previous value')
  assert.deepEqual([...entry.record().icon.rgba], [9, 8, 7, 255])
})

test('IconName and IconThemePath resolve through the theme resolver with tint and HiDPI', async () => {
  const files = new Map()
  const put = (path, data, mtime = 100) => files.set(path, { data, mtime })
  const fs = {
    stat: async (path) => {
      const entry = files.get(path)
      return entry === undefined ? null : { isFile: () => true, mtimeMs: entry.mtime }
    },
    read: async (path) => {
      const entry = files.get(path)
      if (entry === undefined) throw new Error(`ENOENT ${path}`)
      return entry.data
    },
  }
  const xpm = (r, g, b) => `/* XPM */
static char * icon_xpm[] = {
"1 1 1 1",
"a c #${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}",
"a"
};`
  put('/custom/icons/app.xpm', xpm(10, 20, 30))
  put('/custom/icons/app-symbolic.xpm', xpm(0, 0, 0))
  put('/home/u/.icons/Test/index.theme', `[Icon Theme]
Name=Test
Directories=16x16/apps,16x16@2x/apps

[16x16/apps]
Size=16
Type=Fixed

[16x16@2x/apps]
Size=16
Scale=2
Type=Fixed
`)
  put('/home/u/.icons/Test/16x16/apps/themed.xpm', xpm(1, 1, 1))
  put('/home/u/.icons/Test/16x16@2x/apps/themed.xpm', xpm(2, 2, 2))
  const resolver = create_theme_resolver({
    home: '/home/u',
    xdg_data_home: '/home/u/.local/share',
    xdg_data_dirs: '/usr/share',
    stat: fs.stat,
    readFile: fs.read,
  })
  const bus = create_bus({
    properties: new Map([[`org.example.Item${ITEM_PATH}`, props_of({
      Id: 'app',
      Title: 'App',
      IconName: 'app',
      IconPixmap: [],
      IconThemePath: '/custom/icons',
    })]]),
  })
  const entry = create_item({ bus, service: 'org.example.Item', resolver, target: 16, scale: 1, color: '#ff0000' })
  await entry.refresh()
  assert.deepEqual([...entry.record().icon.rgba], [10, 20, 30, 255])

  const themed = create_item({
    bus: create_bus({
      properties: new Map([[`org.example.Item${ITEM_PATH}`, props_of({
        Id: 'app',
        Title: 'App',
        IconName: 'themed',
        IconPixmap: [],
      })]]),
    }),
    service: 'org.example.Item',
    resolver,
    target: 32,
    scale: 2,
    theme: 'Test',
  })
  await themed.refresh()
  assert.deepEqual([...themed.record().icon.rgba], [2, 2, 2, 255])

  const symbolic = create_item({
    bus: create_bus({
      properties: new Map([[`org.example.Item${ITEM_PATH}`, props_of({
        Id: 'app',
        Title: 'App',
        IconName: 'app-symbolic',
        IconPixmap: [],
        IconThemePath: '/custom/icons',
      })]]),
    }),
    service: 'org.example.Item',
    resolver,
    target: 16,
    scale: 1,
    color: '#00ff00',
  })
  await symbolic.refresh()
  assert.deepEqual([...symbolic.record().icon.rgba], [0, 255, 0, 255])
})

test('the watcher owns both names, validates registration and dedupes duplicates', async () => {
  const bus = create_bus({ properties: new Map([[`org.example.Item${ITEM_PATH}`, full_props()]]) })
  const watcher = create_watcher({ bus })
  await watcher.start()
  assert.deepEqual(bus.names, ['org.freedesktop.StatusNotifierWatcher', WATCHER_IFACE])
  const register = (address, sender = ':1.7', serial = 10) =>
    bus.deliver({
      type: 'method_call',
      sender,
      path: WATCHER_PATH,
      interface: WATCHER_IFACE,
      member: 'RegisterStatusNotifierItem',
      body: [address],
      serial,
    })
  await register('org.example.Item')
  const registered = bus.emitted.filter((entry) => entry.member === 'StatusNotifierItemRegistered')
  assert.equal(registered.length, 1)
  await register('org.example.Item', ':1.8', 11)
  assert.equal(bus.emitted.filter((entry) => entry.member === 'StatusNotifierItemRegistered').length, 1)
  assert.equal(bus.gets.get('org.example.Item'), 2)
  await register('', ':1.7', 12)
  const empty = bus.sent.find((message) => message.replySerial === 12)
  assert.equal(empty.type, 'error')
  assert.equal(empty.errorName, 'org.freedesktop.DBus.Error.InvalidArgs')
  await bus.deliver({
    type: 'method_call',
    path: WATCHER_PATH,
    interface: WATCHER_IFACE,
    member: 'RegisterStatusNotifierItem',
    body: ['org.example.Other'],
    serial: 13,
  })
  const no_sender = bus.sent.find((message) => message.replySerial === 13)
  assert.equal(no_sender.type, 'error')
  await watcher.stop()
})

test('host registration tracks owners, emits host signals and cleans up on owner loss', async () => {
  const owners = new Map([['org.example.Host', ':1.90']])
  const bus = create_bus({ owners })
  bus.unique_name = ''
  const watcher = create_watcher({ bus })
  await watcher.start()
  const host_call = (host, serial) =>
    bus.deliver({
      type: 'method_call',
      sender: ':1.7',
      path: WATCHER_PATH,
      interface: WATCHER_IFACE,
      member: 'RegisterStatusNotifierHost',
      body: [host],
      serial,
    })
  const status_call = async (serial) => {
    await bus.deliver({
      type: 'method_call',
      sender: ':1.7',
      path: WATCHER_PATH,
      interface: WATCHER_IFACE,
      member: 'IsStatusNotifierHostRegistered',
      body: [],
      serial,
    })
    return bus.sent.find((message) => message.replySerial === serial).body[0]
  }
  assert.equal(await status_call(20), false)
  await host_call('org.example.Host', 21)
  assert.equal(await status_call(22), true)
  assert.ok(bus.emitted.some((entry) => entry.member === 'StatusNotifierHostRegistered'))
  await bus.deliver({
    type: 'signal',
    sender: 'org.freedesktop.DBus',
    path: '/org/freedesktop/DBus',
    interface: 'org.freedesktop.DBus',
    member: 'NameOwnerChanged',
    body: ['org.example.Host', ':1.90', ''],
  })
  assert.equal(await status_call(23), false)
  assert.ok(bus.emitted.some((entry) => entry.member === 'StatusNotifierHostUnregistered'))
  await watcher.stop()
})

test('RegisteredStatusNotifierItems reports service and service+path forms', async () => {
  const bus = create_bus({
    properties: new Map([
      [`org.example.A${ITEM_PATH}`, full_props()],
      [':1.9/org/example/Item', full_props()],
    ]),
  })
  const watcher = create_watcher({ bus })
  await watcher.start()
  await bus.deliver({
    type: 'method_call',
    sender: ':1.7',
    path: WATCHER_PATH,
    interface: WATCHER_IFACE,
    member: 'RegisterStatusNotifierItem',
    body: ['org.example.A'],
    serial: 1,
  })
  await bus.deliver({
    type: 'method_call',
    sender: ':1.9',
    path: WATCHER_PATH,
    interface: WATCHER_IFACE,
    member: 'RegisterStatusNotifierItem',
    body: ['/org/example/Item'],
    serial: 2,
  })
  await bus.deliver({
    type: 'method_call',
    sender: ':1.7',
    path: WATCHER_PATH,
    interface: 'org.freedesktop.StatusNotifierWatcher',
    member: 'RegisteredStatusNotifierItems',
    body: [],
    serial: 3,
  })
  const reply = bus.sent.find((message) => message.replySerial === 3)
  assert.deepEqual(reply.body, [['org.example.A', ':1.9/org/example/Item']])
  await watcher.stop()
})
