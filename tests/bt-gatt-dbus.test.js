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
await test('GATT UUID and flag helpers convert between bytes, text and property bits', () => {
  assert.equal(uuid_text('180F'), '0000180f-0000-1000-8000-00805f9b34fb')
  assert.equal(normalize_gatt_uuid(0x2a19), '00002a19-0000-1000-8000-00805f9b34fb')
  assert.deepEqual(uuid_to_bytes('2a19'), Uint8Array.of(0x19, 0x2a))
  assert.equal(uuid_from_bytes(Uint8Array.of(0x19, 0x2a)), '00002a19-0000-1000-8000-00805f9b34fb')
  const full = uuid_to_bytes('12345678-1234-5678-9abc-def012345678')
  assert.equal(full.length, 16)
  assert.equal(uuid_from_bytes(full), '12345678-1234-5678-9abc-def012345678')
  assert.ok(uuid_to_bytes('nope') instanceof Error)
  const bits = GATT_PROPERTIES.READ | GATT_PROPERTIES.WRITE | GATT_PROPERTIES.NOTIFY
  assert.deepEqual(flags_from_properties(bits), ['read', 'write', 'notify'])
  assert.equal(properties_from_flags(['read', 'encrypt-write']), GATT_PROPERTIES.READ | GATT_PROPERTIES.WRITE)
})
await test('GATT application objects serve properties, ReadValue/WriteValue offsets and notifications', async () => {
  const bus = create_bus()
  const server = create_server({ bus })
  const manager = create_gatt_manager({ path: '/org/bluez/hci0', server, bus, now: () => 1000 })
  server.start()
  const writes = []
  const app = manager.add_application(
    '/com/example/app',
    battery_service({
      write: (bytes, options) => {
        writes.push({ bytes: bytes.slice(), offset: options.get('offset')?.value ?? 0 })
        return null
      },
    }),
  )
  assert.ok(!(app instanceof Error), app?.message)
  const service_path = '/com/example/app/service0'
  const char_path = `${service_path}/char0`
  const desc_path = `${char_path}/desc0`

  const managed = await bus.invoke({ path: '/', interface: OBJECT_MANAGER, member: 'GetManagedObjects' })
  const objects = managed.reply.body[0]
  assert.ok(objects.get('/org/bluez/hci0').has(GATT_MANAGER_IFACE))
  assert.deepEqual(
    objects.get(service_path).get(GATT_SERVICE_IFACE).get('UUID'),
    v('s', '0000180f-0000-1000-8000-00805f9b34fb'),
  )
  assert.deepEqual(objects.get(service_path).get(GATT_SERVICE_IFACE).get('Primary'), v('b', true))
  const characteristic = objects.get(char_path).get(GATT_CHARACTERISTIC_IFACE)
  assert.deepEqual(characteristic.get('UUID'), v('s', '00002a19-0000-1000-8000-00805f9b34fb'))
  assert.deepEqual(characteristic.get('Service'), v('o', service_path))
  assert.deepEqual(characteristic.get('Value'), v('ay', Uint8Array.of(1, 2, 3, 4, 5)))
  assert.deepEqual(characteristic.get('Flags'), v('as', ['read', 'write', 'notify']))
  assert.deepEqual(characteristic.get('MTU'), v('q', 64))
  assert.deepEqual(characteristic.get('Notifying'), v('b', false))
  assert.deepEqual(objects.get(desc_path).get(GATT_DESCRIPTOR_IFACE).get('Characteristic'), v('o', char_path))

  const sliced = await bus.invoke({
    path: char_path,
    interface: GATT_CHARACTERISTIC_IFACE,
    member: 'ReadValue',
    signature: 'a{sv}',
    body: [variants({ offset: v('q', 1), mtu: v('q', 4) })],
  })
  assert.equal(sliced.reply.type, 'method_return')
  assert.equal(sliced.reply.signature, 'ay')
  assert.deepEqual(sliced.reply.body[0], Uint8Array.of(2, 3, 4))

  const bad_offset = await bus.invoke({
    path: char_path,
    interface: GATT_CHARACTERISTIC_IFACE,
    member: 'ReadValue',
    signature: 'a{sv}',
    body: [variants({ offset: v('q', 99) })],
  })
  assert.equal(bad_offset.reply.type, 'error')
  assert.equal(bad_offset.reply.errorName, ERROR.InvalidArguments)

  const written = await bus.invoke({
    path: char_path,
    interface: GATT_CHARACTERISTIC_IFACE,
    member: 'WriteValue',
    signature: 'aya{sv}',
    body: [Uint8Array.of(9, 8), variants({ offset: v('q', 2) })],
  })
  assert.equal(written.reply.type, 'method_return')
  assert.deepEqual(writes, [{ bytes: Uint8Array.of(9, 8), offset: 2 }])
  const after_write = await bus.invoke({
    path: char_path,
    interface: PROPERTIES,
    member: 'Get',
    signature: 'ss',
    body: [GATT_CHARACTERISTIC_IFACE, 'Value'],
  })
  assert.deepEqual(after_write.reply.body[0], v('ay', Uint8Array.of(1, 2, 9, 8, 5)))

  const notify = await bus.invoke({
    path: char_path,
    interface: GATT_CHARACTERISTIC_IFACE,
    member: 'StartNotify',
  })
  assert.equal(notify.reply.type, 'method_return')
  assert.deepEqual(
    (await bus.invoke({
      path: char_path,
      interface: PROPERTIES,
      member: 'Get',
      signature: 'ss',
      body: [GATT_CHARACTERISTIC_IFACE, 'Notifying'],
    })).reply.body[0],
    v('b', true),
  )
  server.flush()
  bus.sent.length = 0
  assert.equal(manager.notify_value(char_path, Uint8Array.of(42)), null)
  server.flush()
  const changed = bus.sent.filter((entry) =>
    entry.member === 'PropertiesChanged' &&
    entry.path === char_path && entry.body?.[0] === GATT_CHARACTERISTIC_IFACE
  )
  assert.ok(changed.some((entry) => entry.body[1].get('Value')?.value[0] === 42))
  await bus.invoke({ path: char_path, interface: GATT_CHARACTERISTIC_IFACE, member: 'StopNotify' })
  assert.equal(manager.application('/com/example/app').app.characteristics[0].notifying, false)

  const descriptor_read = await bus.invoke({
    path: desc_path,
    interface: GATT_DESCRIPTOR_IFACE,
    member: 'ReadValue',
    signature: 'a{sv}',
    body: [new Map()],
  })
  assert.deepEqual(descriptor_read.reply.body[0], Uint8Array.of(0, 0))
  const descriptor_write = await bus.invoke({
    path: desc_path,
    interface: GATT_DESCRIPTOR_IFACE,
    member: 'WriteValue',
    signature: 'aya{sv}',
    body: [Uint8Array.of(1, 0), new Map()],
  })
  assert.equal(descriptor_write.reply.type, 'method_return')
  assert.deepEqual(
    (await bus.invoke({
      path: desc_path,
      interface: PROPERTIES,
      member: 'Get',
      signature: 'ss',
      body: [GATT_DESCRIPTOR_IFACE, 'Value'],
    })).reply.body[0],
    v('ay', Uint8Array.of(1, 0)),
  )

  server.stop()
  manager.stop()
})
