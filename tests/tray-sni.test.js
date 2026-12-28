// tray sni — a fake bus speaks the shapes in docs/DBUS.md: property maps of
// `{ signature, value }`, method replies as body arrays, errors as Error values.
// No daemon, no sockets: the watcher is driven entirely by delivered messages.

import { assert, test } from 'test:runner'
import { WATCHER_IFACE } from '../src/tray/sni/watcher.js'
import { FALLBACK_GLYPH } from '../src/tray/sni/icon.js'
import { item } from '../src/tray/provider.js'
import {
  call_method,
  field,
  ITEM_IFACE,
  item_props,
  properties_call,
  register,
  reply_to,
  setup,
} from './tray-sni-helpers.js'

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
