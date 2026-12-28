import { assert, test } from 'test:runner'
import { create_server } from '../src/bt/dbus/server.js'
import {
  BLUEZ_NAME,
  ERROR,
  GATT_CHARACTERISTIC_IFACE,
  GATT_DESCRIPTOR_IFACE,
  GATT_MANAGER_IFACE,
  GATT_SERVICE_IFACE,
  OBJECT_MANAGER,
  PROPERTIES,
} from '../src/bt/dbus/names.js'
import { create_gatt_manager } from '../src/bt/gatt_manager.js'
import {
  flags_from_properties,
  normalize_gatt_uuid,
  properties_from_flags,
  uuid_from_bytes,
  uuid_text,
  uuid_to_bytes,
} from '../src/bt/profiles/gatt/index.js'
import { GATT_PROPERTIES } from '../src/bt/profiles/gatt/constants.js'
import { battery_service, create_bus, matches, settle, v, variants } from './bt-gatt-dbus-helpers.js'
await test('GattManager1 registers remote applications through ObjectManager and unregisters them', async () => {
  const remote_objects = new Map([
    [
      '/app/svc0',
      new Map([
        [
          GATT_SERVICE_IFACE,
          new Map([
            ['UUID', v('s', '0000180f-0000-1000-8000-00805f9b34fb')],
            ['Primary', v('b', true)],
            ['Device', v('o', '/org/bluez/hci0')],
            ['Includes', v('ao', [])],
          ]),
        ],
      ]),
    ],
    [
      '/app/svc0/c0',
      new Map([
        [
          GATT_CHARACTERISTIC_IFACE,
          new Map([
            ['UUID', v('s', '00002a19-0000-1000-8000-00805f9b34fb')],
            ['Service', v('o', '/app/svc0')],
            ['Value', v('ay', Uint8Array.of(88))],
            ['Flags', v('as', ['read'])],
            ['MTU', v('q', 185)],
          ]),
        ],
      ]),
    ],
  ])
  const bus = create_bus({
    call_handler: (request) => request.member === 'GetManagedObjects' ? [remote_objects] : Error('unexpected call'),
  })
  const server = create_server({ bus })
  const manager = create_gatt_manager({ path: '/org/bluez/hci0', server, bus })
  server.start()

  const registered = await bus.invoke({
    sender: ':1.77',
    path: '/org/bluez/hci0',
    interface: GATT_MANAGER_IFACE,
    member: 'RegisterApplication',
    signature: 'oa{sv}',
    body: ['/app', variants({ Role: v('s', 'server') })],
  })
  assert.equal(registered.reply.type, 'method_return')
  const call = bus.calls.find((entry) => entry.member === 'GetManagedObjects')
  assert.deepEqual({
    destination: call.destination,
    path: call.path,
    interface: call.interface,
  }, { destination: ':1.77', path: '/app', interface: OBJECT_MANAGER })
  const value = await bus.invoke({
    path: '/app/svc0/c0',
    interface: PROPERTIES,
    member: 'Get',
    signature: 'ss',
    body: [GATT_CHARACTERISTIC_IFACE, 'Value'],
  })
  assert.deepEqual(value.reply.body[0], v('ay', Uint8Array.of(88)))
  const mtu = await bus.invoke({
    path: '/app/svc0/c0',
    interface: PROPERTIES,
    member: 'Get',
    signature: 'ss',
    body: [GATT_CHARACTERISTIC_IFACE, 'MTU'],
  })
  assert.deepEqual(mtu.reply.body[0], v('q', 185))

  const duplicate = await bus.invoke({
    sender: ':1.77',
    path: '/org/bluez/hci0',
    interface: GATT_MANAGER_IFACE,
    member: 'RegisterApplication',
    signature: 'oa{sv}',
    body: ['/app', new Map()],
  })
  assert.equal(duplicate.reply.errorName, ERROR.AlreadyExists)
  const invalid = await bus.invoke({
    sender: ':1.77',
    path: '/org/bluez/hci0',
    interface: GATT_MANAGER_IFACE,
    member: 'RegisterApplication',
    signature: 'oa{sv}',
    body: ['not/a/path', new Map()],
  })
  assert.equal(invalid.reply.errorName, ERROR.InvalidArguments)

  const unregistered = await bus.invoke({
    path: '/org/bluez/hci0',
    interface: GATT_MANAGER_IFACE,
    member: 'UnregisterApplication',
    signature: 'o',
    body: ['/app'],
  })
  assert.equal(unregistered.reply.type, 'method_return')
  const gone = await bus.invoke({ path: '/', interface: OBJECT_MANAGER, member: 'GetManagedObjects' })
  assert.equal(gone.reply.body[0].has('/app/svc0'), false)
  const missing = await bus.invoke({
    path: '/org/bluez/hci0',
    interface: GATT_MANAGER_IFACE,
    member: 'UnregisterApplication',
    signature: 'o',
    body: ['/app'],
  })
  assert.equal(missing.reply.errorName, ERROR.DoesNotExist)
  server.stop()
  manager.stop()
})
await test('GATT application validation rejects bad descriptors and unknown links', async () => {
  const bus = create_bus()
  const server = create_server({ bus })
  const manager = create_gatt_manager({ path: '/org/bluez/hci0', server, bus })
  const bad_uuid = manager.add_application('/bad', { services: [{ uuid: 'nope', characteristics: [] }] })
  assert.equal(bad_uuid.name, ERROR.InvalidArguments)
  const invalid_path = manager.add_application('relative', { services: [] })
  assert.equal(invalid_path.name, ERROR.InvalidArguments)
  assert.equal(manager.applications().size, 0)
  await settle()
})
