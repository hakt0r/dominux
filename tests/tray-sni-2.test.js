// tray sni — a fake bus speaks the shapes in docs/DBUS.md: property maps of
// `{ signature, value }`, method replies as body arrays, errors as Error values.
// No daemon, no sockets: the watcher is driven entirely by delivered messages.

import { assert, test } from 'test:runner'
import { create_watcher } from '../src/tray/sni/watcher.js'
import { create_item } from '../src/tray/sni/item.js'
import { create_menu_client } from '../src/tray/sni/menu.js'
import { decode_icon, decode_pixmap, FALLBACK_GLYPH, nearest_pixmap, TARGET_SIZE } from '../src/tray/sni/icon.js'
import { item, menu } from '../src/tray/provider.js'
import {
  call_method,
  create_bus,
  expected_menu,
  fill,
  ITEM_IFACE,
  item_props,
  menu_bus,
  menu_replies,
  register,
  reply_to,
  setup,
} from './tray-sni-helpers.js'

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
