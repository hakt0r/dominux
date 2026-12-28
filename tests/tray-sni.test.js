// tray sni — a fake bus speaks the shapes in docs/DBUS.md: property maps of
// `{ signature, value }`, method replies as body arrays, errors as Error values.
// No daemon, no sockets: the watcher is driven entirely by delivered messages.

import { test, assert } from 'test:runner'
import { create_watcher, WATCHER_IFACE, WATCHER_PATH } from '../src/tray/sni/watcher.js'
import { create_item } from '../src/tray/sni/item.js'
import { create_menu_client } from '../src/tray/sni/menu.js'
import { decode_icon, decode_pixmap, nearest_pixmap, FALLBACK_GLYPH, TARGET_SIZE } from '../src/tray/sni/icon.js'
import { item, menu, section } from '../src/tray/provider.js'

const ITEM_IFACE = 'org.kde.StatusNotifierItem'
const MENU_IFACE = 'com.canonical.dbusmenu'
const BUTTON = 1234

const infer = (value) => (typeof value === 'boolean' ? 'b' : typeof value === 'number' ? 'i' : 's')
const variant = (value, signature = infer(value)) => ({ signature, value })
const props_of = (entries) => new Map(Object.entries(entries).map(([name, value]) => [name, variant(value)]))
const field = (name, value) => ({ name, ...variant(value) })

const matches = (rule, message) => {
  if ((rule.type ?? 'signal') !== message.type) return false
  return ['sender', 'interface', 'member', 'path'].every((key) => rule[key] === undefined || rule[key] === message[key])
}

const create_bus = ({ properties = new Map(), replies = new Map() } = {}) => {
  const calls = []
  const sent = []
  const emitted = []
  const names = []
  const handlers = []
  return {
    unique_name: ':1.1',
    calls,
    sent,
    emitted,
    names,
    async call(request) {
      calls.push(request)
      const reply = replies.get(`${request.interface}.${request.member}`)
      return reply === undefined ? new Error(`fake: no reply for ${request.member}`) : reply(request)
    },
    async get_all_properties(request) {
      calls.push({ ...request, member: 'GetAll' })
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
}

const node = (id, entries, children = []) => [
  id,
  props_of(entries),
  children.map((child) => ({ signature: '(ia{sv}av)', value: child })),
]

const LAYOUT = node(0, { 'children-display': 'submenu' }, [
  node(10, { label: 'Copy', enabled: false }),
  node(11, { label: '', type: 'separator' }),
  node(12, { label: 'Spelling', 'children-display': 'submenu' }, [
    node(13, { label: 'English', 'toggle-type': 'radio', 'toggle-state': 1, 'icon-name': 'flag' }),
    node(14, { label: 'German', 'toggle-type': 'radio', 'toggle-state': 0 }),
    node(15, { label: '', type: 'separator' }),
    node(16, { label: 'Custom', 'toggle-type': 'checkbox', 'toggle-state': 1, 'icon-name': 'checkmark' }),
    node(17, { label: 'Hidden', visible: false }),
  ]),
  node(18, { label: 'Quit', 'icon-name': 'application-exit' }),
])

const menu_replies = () =>
  new Map([
    [`${MENU_IFACE}.AboutToShow`, () => [true]],
    [`${MENU_IFACE}.GetLayout`, () => [3, LAYOUT]],
    [`${MENU_IFACE}.Event`, () => []],
  ])

const fill = (width, height, pixel) => {
  const data = new Uint8Array(width * height * 4)
  for (let at = 0; at < data.length; at += 4) data.set(pixel, at)
  return data
}

const CLIPMAN_PIXMAP = [2, 2, Uint8Array.from([255, 255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 10, 20, 30])]
const CLIPMAN_PIXELS = [CLIPMAN_PIXMAP]

const item_props = (extra = {}) =>
  props_of({
    Id: 'clipman',
    Title: 'Clipman',
    Status: 'Active',
    IconName: 'clipman',
    IconPixmap: CLIPMAN_PIXELS,
    Menu: '/MenuBar',
    ItemIsMenu: false,
    ToolTip: ['', [], 'Clipboard', '2 items'],
    ...extra,
  })

const setup = async ({ props = item_props(), menu_replies: replies = menu_replies() } = {}) => {
  const bus = create_bus({
    properties: new Map([['org.example.Item/StatusNotifierItem', props]]),
    replies,
  })
  const watcher = create_watcher({ bus })
  await watcher.start()
  return { bus, watcher }
}

const register = (bus, body, sender = ':1.7', serial = 40) =>
  bus.deliver({
    type: 'method_call',
    sender,
    path: WATCHER_PATH,
    interface: WATCHER_IFACE,
    member: 'RegisterStatusNotifierItem',
    body,
    serial,
  })

const call_method = (bus, member, body = [], extra = {}) =>
  bus.deliver({
    type: 'method_call',
    sender: extra.sender ?? ':1.7',
    path: WATCHER_PATH,
    interface: WATCHER_IFACE,
    member,
    body,
    serial: extra.serial ?? 41,
  })

const reply_to = (bus, serial) => bus.sent.find((message) => message.replySerial === serial) ?? null

const properties_call = (bus, member, body, serial) =>
  bus.deliver({
    type: 'method_call',
    sender: ':1.7',
    path: WATCHER_PATH,
    interface: 'org.freedesktop.DBus.Properties',
    member,
    body,
    serial,
  })

test('the watcher state is readable through org.freedesktop.DBus.Properties', async () => {
  const { bus } = await setup()
  await register(bus, ['org.example.Item'])
  await properties_call(bus, 'Get', [WATCHER_IFACE, 'RegisteredStatusNotifierItems'], 60)
  assert.equal(reply_to(bus, 60).signature, 'v')
  assert.deepEqual(reply_to(bus, 60).body, [
    { signature: 'as', value: ['org.example.Item'] },
  ])
  await properties_call(bus, 'GetAll', [WATCHER_IFACE], 61)
  const all = reply_to(bus, 61)
  assert.equal(all.signature, 'a{sv}')
  assert.equal(all.body[0].get('IsStatusNotifierHostRegistered').value, true)
  assert.deepEqual(all.body[0].get('RegisteredStatusNotifierItems').value, ['org.example.Item'])
  assert.equal(all.body[0].get('ProtocolVersion').value, 0)
  const announced = bus.emitted.find((entry) => entry.member === 'PropertiesChanged')
  assert.equal(announced.signature, 'sa{sv}as')
  assert.equal(announced.body[0], WATCHER_IFACE)
})

test('watcher owns its name and serves the protocol basics', async () => {
  const { bus, watcher } = await setup()
  assert.deepEqual(bus.names, ['org.freedesktop.StatusNotifierWatcher', WATCHER_IFACE])
  await call_method(bus, 'ProtocolVersion', [], { serial: 50 })
  assert.deepEqual(reply_to(bus, 50), {
    type: 'method_return',
    destination: ':1.7',
    replySerial: 50,
    signature: 'i',
    body: [0],
  })
  await call_method(bus, 'IsStatusNotifierHostRegistered', [], { serial: 51 })
  assert.deepEqual(reply_to(bus, 51).body, [true], 'the bar hosts the watcher in-process')
  await call_method(bus, 'RegisterStatusNotifierHost', ['org.example.Host'], { serial: 52 })
  await call_method(bus, 'IsStatusNotifierHostRegistered', [], { serial: 53 })
  assert.deepEqual(reply_to(bus, 53).body, [true])
  await watcher.stop()
  assert.deepEqual(bus.names, [
    'org.freedesktop.StatusNotifierWatcher',
    WATCHER_IFACE,
    '-org.freedesktop.StatusNotifierWatcher',
    `-${WATCHER_IFACE}`,
  ])
})

test('registration by bus name fetches the item properties', async () => {
  const { bus, watcher } = await setup()
  await register(bus, ['org.example.Item'])
  const record = watcher.items()[0]
  assert.equal(record.key, 'org.example.Item:/StatusNotifierItem')
  assert.equal(record.id, 'clipman')
  assert.equal(record.title, 'Clipman')
  assert.equal(record.status, 'Active')
  assert.equal(record.glyph, '')
  assert.equal(record.icon.width, 2)
  assert.deepEqual([...record.icon.rgba], [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 128, 10, 20, 30, 0])
  const get_all = bus.calls.find((entry) => entry.member === 'GetAll')
  assert.equal(get_all.interface, ITEM_IFACE)
  assert.equal(get_all.destination, 'org.example.Item')
  assert.equal(get_all.path, '/StatusNotifierItem')
  const announced = bus.emitted.find((entry) => entry.member === 'StatusNotifierItemRegistered')
  assert.equal(announced.signature, 's')
  assert.deepEqual(announced.body, ['org.example.Item:/StatusNotifierItem'])
})

test('registration by object path resolves against the caller', async () => {
  const { bus, watcher } = await setup()
  await register(bus, ['/org/example/Item'], ':1.9')
  assert.deepEqual(
    watcher.items().map((entry) => entry.key),
    [':1.9:/org/example/Item'],
  )
  const get_all = bus.calls.find((entry) => entry.member === 'GetAll')
  assert.equal(get_all.destination, ':1.9')
  assert.equal(get_all.path, '/org/example/Item')
  await call_method(bus, 'RegisteredStatusNotifierItems', [], { serial: 60 })
  assert.equal(reply_to(bus, 60).signature, 'as')
  assert.deepEqual(reply_to(bus, 60).body, [[':1.9/org/example/Item']])
})

test('an item without a pixmap falls back to the glyph and a passive status', async () => {
  const props = item_props({ IconPixmap: [], Status: 'Nonsense', ItemIsMenu: true })
  const { bus, watcher } = await setup({ props })
  await register(bus, ['org.example.Item'])
  const record = watcher.items()[0]
  assert.equal(record.icon, null)
  assert.equal(record.glyph, FALLBACK_GLYPH)
  assert.equal(record.status, 'Passive')
})

test('item signals refresh the stored properties in place', async () => {
  const props = item_props()
  const { bus, watcher } = await setup({ props })
  await register(bus, ['org.example.Item'])
  props.set('Title', field('Title', 'Clipman 2'))
  props.set('Status', field('Status', 'NeedsAttention'))
  await bus.deliver({
    type: 'signal',
    sender: 'org.example.Item',
    path: '/StatusNotifierItem',
    interface: ITEM_IFACE,
    member: 'NewTitle',
    body: [],
  })
  const record = watcher.items()[0]
  assert.equal(record.title, 'Clipman 2')
  assert.equal(record.status, 'NeedsAttention')
})

test('NameOwnerChanged drops the items of a vanished service', async () => {
  const { bus, watcher } = await setup()
  await register(bus, ['org.example.Item'])
  await bus.deliver({
    type: 'signal',
    sender: 'org.freedesktop.DBus',
    path: '/org/freedesktop/DBus',
    interface: 'org.freedesktop.DBus',
    member: 'NameOwnerChanged',
    body: ['org.example.Item', ':1.7', ''],
  })
  assert.equal(watcher.items().length, 0)
  const gone = bus.emitted.find((entry) => entry.member === 'StatusNotifierItemUnregistered')
  assert.deepEqual(gone.body, ['org.example.Item:/StatusNotifierItem'])
})

test('the watcher reports unknown items and methods as values', async () => {
  const { bus, watcher } = await setup()
  assert.ok((await watcher.menu_for('nope:/x')) instanceof Error)
  assert.ok((await watcher.activate('nope:/x', 1, 2)) instanceof Error)
  assert.ok((await watcher.select('nope:/x', 'menu:1')) instanceof Error)
  await call_method(bus, 'Dance', [], { serial: 70 })
  const failure = reply_to(bus, 70)
  assert.equal(failure.type, 'error')
  assert.equal(failure.errorName, 'org.freedesktop.DBus.Error.UnknownMethod')
})

test('IconPixmap is network-order ARGB32 decoded to straight RGBA', () => {
  const icon = decode_pixmap([1, 1, Uint8Array.from([0x40, 0x11, 0x22, 0x33])])
  assert.equal(icon.width, 1)
  assert.deepEqual([...icon.rgba], [0x11, 0x22, 0x33, 0x40])
  assert.equal(decode_pixmap([1, 1, Uint8Array.from([0, 0, 0])]), null)
  assert.equal(decode_pixmap(null), null)
  assert.equal(decode_icon([], TARGET_SIZE), null)
})

test('the pixmap closest to 22 px wins and larger ones are box-filtered down', () => {
  const small = [16, 16, fill(16, 16, [255, 1, 2, 3])]
  const large = [48, 48, fill(48, 48, [255, 9, 9, 9])]
  assert.equal(nearest_pixmap([small, large]).width, 16)
  assert.equal(decode_icon([small, large]).width, 16)

  const only_large = [44, 44, fill(44, 44, [0, 0, 0, 0])]
  only_large[2].set([50, 200, 100, 50], 0)
  const scaled = decode_icon([only_large])
  assert.equal(scaled.width, 22)
  assert.equal(scaled.height, 22)
  assert.equal(scaled.rgba.length, 22 * 22 * 4)
  assert.deepEqual([...scaled.rgba.slice(0, 4)], [200, 100, 50, 13])
  assert.equal(nearest_pixmap([[0, 0, new Uint8Array(0)]]), null)
})

const menu_bus = (order, { about_to_show = true } = {}) => {
  const replies = menu_replies()
  const bus = create_bus({ replies })
  const call = bus.call
  bus.call = async (request) => {
    order.push(request.member)
    if (!about_to_show && request.member === 'AboutToShow') return new Error('UnknownMethod')
    return call(request)
  }
  return bus
}

const expected_menu = () =>
  menu({
    title: 'Clipman',
    icon: FALLBACK_GLYPH,
    sections: [
      section('', [
        item({ action: 'menu:10', label: 'Copy', disabled: true }),
        item({ kind: 'label', label: '' }),
      ]),
      section('Spelling', [
        item({ kind: 'radio', action: 'menu:13', label: 'English', icon: '󰄯', checked: true }),
        item({ kind: 'radio', action: 'menu:14', label: 'German', checked: false }),
        item({ kind: 'label', label: '' }),
        item({ kind: 'toggle', action: 'menu:16', label: 'Custom', icon: '󰄬', checked: true }),
      ]),
      section('', [item({ action: 'menu:18', label: 'Quit', icon: '󰅂' })]),
    ],
  })

test('a dbusmenu layout maps to the tray kit model', async () => {
  const order = []
  const client = create_menu_client({ bus: menu_bus(order), service: 'org.example.Item', path: '/MenuBar' })
  const model = await client.model({ title: 'Clipman', icon: FALLBACK_GLYPH })
  assert.deepEqual(order, ['AboutToShow', 'GetLayout'])
  assert.deepEqual(model, expected_menu())
})

test('AboutToShow runs before GetLayout and is skipped once unsupported', async () => {
  const order = []
  const client = create_menu_client({
    bus: menu_bus(order, { about_to_show: false }),
    service: 'org.example.Item',
    path: '/MenuBar',
  })
  await client.model()
  await client.model()
  assert.deepEqual(order, ['AboutToShow', 'GetLayout', 'GetLayout'])
})

test('GetLayout asks for revision zero and infinite depth', async () => {
  const order = []
  const bus = menu_bus(order)
  const client = create_menu_client({ bus, service: 'org.example.Item', path: '/MenuBar' })
  await client.model()
  const call = bus.calls.find((entry) => entry.member === 'GetLayout')
  assert.equal(call.signature, 'uias')
  assert.deepEqual(call.body, [0, -1, []])
  assert.equal(call.destination, 'org.example.Item')
  assert.equal(call.path, '/MenuBar')
})

test('a selection sends Event with the numeric id, clicked and a u32 timestamp', async () => {
  const order = []
  const bus = menu_bus(order)
  const client = create_menu_client({ bus, service: 'org.example.Item', path: '/MenuBar', now: () => 4242 })
  assert.equal(await client.select('menu:12'), true)
  const call = bus.calls.find((entry) => entry.member === 'Event')
  assert.equal(call.signature, 'isvu')
  assert.deepEqual(call.body, [12, 'clicked', { signature: 'i', value: 0 }, 4242])
  const unknown = await client.select('nope')
  assert.ok(unknown instanceof Error)
  assert.equal(bus.calls.filter((entry) => entry.member === 'Event').length, 1)
})

test('the watcher exposes the menu of a registered item', async () => {
  const bus = create_bus({
    properties: new Map([['org.example.Item/StatusNotifierItem', item_props()]]),
    replies: menu_replies(),
  })
  const watcher = create_watcher({ bus })
  await watcher.start()
  await register(bus, ['org.example.Item'])
  const model = await watcher.menu_for('org.example.Item:/StatusNotifierItem')
  assert.deepEqual(model, expected_menu())
  assert.equal(await watcher.select('org.example.Item:/StatusNotifierItem', 'menu:18'), true)
  const event = bus.calls.find((entry) => entry.member === 'Event')
  assert.deepEqual(event.body.slice(0, 2), [18, 'clicked'])
  await watcher.stop()
})

test('item activation forwards integer screen coordinates', async () => {
  const bus = create_bus({
    properties: new Map([['org.example.Item/StatusNotifierItem', item_props()]]),
    replies: new Map([
      [`${ITEM_IFACE}.Activate`, () => []],
      [`${ITEM_IFACE}.SecondaryActivate`, () => []],
    ]),
  })
  const entry = create_item({ bus, service: 'org.example.Item' })
  await entry.refresh()
  assert.equal(await entry.activate(100.6, 50.2), true)
  assert.equal(await entry.secondary(-3, 0), true)
  const calls = bus.calls.filter((request) => request.member !== 'GetAll')
  assert.equal(calls[0].member, 'Activate')
  assert.equal(calls[0].signature, 'ii')
  assert.equal(calls[0].interface, ITEM_IFACE)
  assert.deepEqual(calls[0].body, [100, 50])
  assert.deepEqual(calls[1].body, [-3, 0])
})

test('activation failures stay values and a bare item has no menu', async () => {
  const bus = create_bus()
  const entry = create_item({ bus, service: 'org.example.Gone' })
  await entry.refresh()
  assert.ok((await entry.activate(1, 1)) instanceof Error)
  assert.ok((await entry.menu()) instanceof Error)
  assert.ok((await entry.select('menu:1')) instanceof Error)
})
