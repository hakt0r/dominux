import { assert, test } from 'test:runner'
import { create_item } from '../src/tray/sni/item.js'
import { create_watcher, WATCHER_IFACE, WATCHER_PATH } from '../src/tray/sni/watcher.js'
import { button_action, root_point } from '../src/tray/sni/input.js'
import { create_menu_proxy } from '../src/tray/menu-proxy.js'
import { item, menu, section } from '../src/tray/provider.js'

const ITEM_IFACE = 'org.kde.StatusNotifierItem'
const DBUS_IFACE = 'org.freedesktop.DBus'
const DBUS_PATH = '/org/freedesktop/DBus'

const infer = (value) => (typeof value === 'boolean' ? 'b' : typeof value === 'number' ? 'i' : 's')
const variant = (value, signature = infer(value)) => ({ signature, value })
const props_of = (entries) => new Map(Object.entries(entries).map(([name, value]) => [name, variant(value)]))

const matches = (rule, message) => {
  if ((rule.type ?? 'signal') !== message.type) return false
  if (rule.interface !== undefined && rule.interface !== message.interface) return false
  if (rule.member !== undefined && rule.member !== message.member) return false
  if (rule.path !== undefined && rule.path !== message.path) return false
  if (rule.sender === undefined) return true
  if (!String(rule.sender).startsWith(':')) return true
  return rule.sender === message.sender
}

const create_bus = ({ owners = new Map(), properties = new Map(), replies = new Map() } = {}) => {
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
      for (const entry of [...handlers]) if (matches(entry.rule, full)) await entry.handler(full)
    },
  }
  return bus
}

const item_props = (extra = {}) =>
  props_of({
    Id: 'app',
    Title: 'App',
    Status: 'Active',
    IconName: 'app',
    IconPixmap: [],
    Menu: '/MenuBar',
    ItemIsMenu: false,
    ...extra,
  })

const register = (bus, address, sender = ':1.7', serial = 40) =>
  bus.deliver({
    type: 'method_call',
    sender,
    path: WATCHER_PATH,
    interface: WATCHER_IFACE,
    member: 'RegisterStatusNotifierItem',
    body: [address],
    serial,
  })

test('button mapping routes wheel, middle, right, ItemIsMenu and left clicks', () => {
  assert.deepEqual(button_action({ button: 1 }), { kind: 'activate' })
  assert.deepEqual(button_action({ button: 1, item_is_menu: true, menu_available: true }), { kind: 'menu' })
  assert.deepEqual(button_action({ button: 1, item_is_menu: true, menu_available: false }), { kind: 'context' })
  assert.deepEqual(button_action({ button: 2 }), { kind: 'secondary' })
  assert.deepEqual(button_action({ button: 3, menu_available: true }), { kind: 'menu' })
  assert.deepEqual(button_action({ button: 3, menu_available: false }), { kind: 'context' })
  assert.deepEqual(button_action({ button: 4 }), { kind: 'scroll', delta: 1, orientation: 'vertical' })
  assert.deepEqual(button_action({ button: 5 }), { kind: 'scroll', delta: -1, orientation: 'vertical' })
  assert.deepEqual(button_action({ button: 6 }), { kind: 'scroll', delta: -1, orientation: 'horizontal' })
  assert.deepEqual(button_action({ button: 7 }), { kind: 'scroll', delta: 1, orientation: 'horizontal' })
  assert.equal(button_action({ button: 9 }), null)
})

test('root_point adds the surface origin, including negative multi-output origins', () => {
  assert.deepEqual(root_point({ surface_x: 0, surface_y: 0, x: 100, y: 12 }), { root_x: 100, root_y: 12 })
  assert.deepEqual(root_point({ surface_x: -1920, surface_y: 0, x: 100, y: 12 }), { root_x: -1820, root_y: 12 })
  assert.deepEqual(root_point({ surface_x: 1920, surface_y: 24, x: 3.4, y: 5.6 }), { root_x: 1923, root_y: 30 })
})

test('ItemIsMenu and menu availability are carried into the item record', async () => {
  const bus = create_bus({
    properties: new Map([
      ['org.example.Item/StatusNotifierItem', item_props({ ItemIsMenu: true })],
    ]),
  })
  const entry = create_item({ bus, service: 'org.example.Item' })
  await entry.refresh()
  const record = entry.record()
  assert.equal(record.item_is_menu, true)
  assert.equal(record.menu_available, true)
  const no_menu = create_bus({
    properties: new Map([
      ['org.example.Item/StatusNotifierItem', item_props({ Menu: '/' })],
    ]),
  })
  const bare = create_item({ bus: no_menu, service: 'org.example.Item' })
  await bare.refresh()
  assert.equal(bare.record().menu_available, false)
  assert.ok((await bare.menu()) instanceof Error)
})

test('ContextMenu and Scroll methods send root coordinates and orientation', async () => {
  const bus = create_bus({
    properties: new Map([['org.example.Item/StatusNotifierItem', item_props()]]),
    replies: new Map([
      [`${ITEM_IFACE}.ContextMenu`, () => []],
      [`${ITEM_IFACE}.Scroll`, () => []],
    ]),
  })
  const entry = create_item({ bus, service: 'org.example.Item' })
  await entry.refresh()
  assert.equal(await entry.context(-1820, 30), true)
  assert.equal(await entry.scroll(1, 'vertical'), true)
  assert.equal(await entry.scroll(-1, 'horizontal'), true)
  const calls = bus.calls.filter((request) => request.member !== 'GetAll')
  assert.deepEqual(calls[0].member, 'ContextMenu')
  assert.equal(calls[0].signature, 'ii')
  assert.deepEqual(calls[0].body, [-1820, 30])
  assert.deepEqual(calls[1].body, [1, 'vertical'])
  assert.equal(calls[1].signature, 'is')
  assert.deepEqual(calls[2].body, [-1, 'horizontal'])
})

test('watcher signal handlers only refresh the item whose unique owner sent the signal', async () => {
  const owners = new Map([
    ['org.example.A', ':1.70'],
    ['org.example.B', ':1.71'],
  ])
  const props_a = item_props({ Id: 'a', Title: 'A' })
  const props_b = item_props({ Id: 'b', Title: 'B' })
  const bus = create_bus({
    owners,
    properties: new Map([
      ['org.example.A/StatusNotifierItem', props_a],
      ['org.example.B/StatusNotifierItem', props_b],
    ]),
  })
  const watcher = create_watcher({ bus })
  await watcher.start()
  await register(bus, ['org.example.A'])
  await register(bus, ['org.example.B'], ':1.8', 41)
  assert.equal(bus.gets.get('org.example.A'), 1)
  assert.equal(bus.gets.get('org.example.B'), 1)
  props_b.set('Title', variant('B2'))
  await bus.deliver({
    type: 'signal',
    sender: ':1.71',
    path: '/StatusNotifierItem',
    interface: ITEM_IFACE,
    member: 'NewTitle',
    body: [],
  })
  assert.equal(bus.gets.get('org.example.A'), 1)
  assert.equal(bus.gets.get('org.example.B'), 2)
  assert.equal(watcher.record('org.example.B:/StatusNotifierItem').title, 'B2')
  await watcher.stop()
})

test('unresolved well-known subscriptions still reject signals from another sender', async () => {
  const props_a = item_props({ Id: 'a', Title: 'A' })
  const props_b = item_props({ Id: 'b', Title: 'B' })
  const bus = create_bus({
    properties: new Map([
      ['org.example.A/StatusNotifierItem', props_a],
      ['org.example.B/StatusNotifierItem', props_b],
    ]),
  })
  const watcher = create_watcher({ bus })
  await watcher.start()
  await register(bus, ['org.example.A'])
  await register(bus, ['org.example.B'], ':1.8', 41)
  await bus.deliver({
    type: 'signal',
    sender: ':9.9',
    path: '/StatusNotifierItem',
    interface: ITEM_IFACE,
    member: 'NewTitle',
    body: [],
  })
  assert.equal(bus.gets.get('org.example.A'), 1)
  assert.equal(bus.gets.get('org.example.B'), 1)
  props_b.set('Title', variant('B2'))
  await bus.deliver({
    type: 'signal',
    sender: 'org.example.B',
    path: '/StatusNotifierItem',
    interface: ITEM_IFACE,
    member: 'NewTitle',
    body: [],
  })
  assert.equal(bus.gets.get('org.example.A'), 1)
  assert.equal(bus.gets.get('org.example.B'), 2)
  await watcher.stop()
})

test('NameOwnerChanged rebinds items to the new unique owner and drops vanished ones', async () => {
  const owners = new Map([['org.example.A', ':1.70']])
  const props = item_props({ Id: 'a', Title: 'A' })
  const bus = create_bus({
    owners,
    properties: new Map([['org.example.A/StatusNotifierItem', props]]),
  })
  const watcher = create_watcher({ bus })
  await watcher.start()
  await register(bus, ['org.example.A'])
  await bus.deliver({
    type: 'signal',
    sender: DBUS_IFACE,
    path: DBUS_PATH,
    interface: DBUS_IFACE,
    member: 'NameOwnerChanged',
    body: ['org.example.A', ':1.70', ':1.72'],
  })
  assert.equal(bus.gets.get('org.example.A'), 2, 'rebinding refreshes the item')
  props.set('Title', variant('A3'))
  await bus.deliver({
    type: 'signal',
    sender: ':1.72',
    path: '/StatusNotifierItem',
    interface: ITEM_IFACE,
    member: 'NewTitle',
    body: [],
  })
  assert.equal(watcher.record('org.example.A:/StatusNotifierItem').title, 'A3')
  await bus.deliver({
    type: 'signal',
    sender: DBUS_IFACE,
    path: DBUS_PATH,
    interface: DBUS_IFACE,
    member: 'NameOwnerChanged',
    body: ['org.example.A', ':1.72', ''],
  })
  assert.deepEqual(watcher.items(), [])
  await watcher.stop()
})

test('menu_proxy keeps the cached model through a rerender and refreshes it after select', async () => {
  const first = menu({ title: 'First', sections: [section('', [item({ action: 'menu:1', label: 'One' })])] })
  const second = menu({
    title: 'Second',
    sections: [section('', [item({ action: 'menu:1', label: 'One', checked: true, kind: 'toggle' })])],
  })
  const menus = new Map([['org.example.Item:/StatusNotifierItem', first]])
  const seen = []
  const watcher = {
    select: async (key, action) => {
      seen.push({ key, action, cached: menus.get(key) })
      return true
    },
    menu_for: async () => second,
  }
  const proxy = create_menu_proxy({
    registry: { has: () => false, menu: () => null, act: async () => false },
    sni_menus: menus,
    watcher_of: () => watcher,
  })
  assert.equal(await proxy.act('org.example.Item:/StatusNotifierItem', 'menu:1'), true)
  assert.equal(seen[0].cached, first, 'the cache is not deleted before dispatch')
  assert.equal(proxy.menu('org.example.Item:/StatusNotifierItem'), second)
})

test('menu_proxy keeps the last model when select or refresh fails', async () => {
  const first = menu({ title: 'First', sections: [] })
  const menus = new Map([['key', first]])
  const failing = create_menu_proxy({
    registry: { has: () => false, menu: () => null, act: async () => false },
    sni_menus: menus,
    watcher_of: () => ({
      select: async () => new Error('bus down'),
      menu_for: async () => new Error('bus down'),
    }),
  })
  assert.ok((await failing.act('key', 'menu:1')) instanceof Error)
  assert.equal(menus.get('key'), first)
  const refresh_fails = create_menu_proxy({
    registry: { has: () => false, menu: () => null, act: async () => false },
    sni_menus: menus,
    watcher_of: () => ({ select: async () => true, menu_for: async () => new Error('no layout') }),
  })
  assert.equal(await refresh_fails.act('key', 'menu:1'), true)
  assert.equal(menus.get('key'), first)
})
