// tray-sni-m1 — full StatusNotifierItem properties, targeted refresh merge,
// icon theme resolution, overlay/attention composition and the dual watcher's
// host registration and owner bookkeeping, all on a fake bus.

import { assert, test } from 'test:runner'
import { ITEM_PATH } from '../src/tray/sni/item.js'
import { create_watcher, WATCHER_IFACE, WATCHER_PATH } from '../src/tray/sni/watcher.js'
import { create_bus, full_props } from './tray-sni-m1-helpers.js'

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
