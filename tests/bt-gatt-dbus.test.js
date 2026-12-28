import { test, assert } from 'test:runner'
import { create_server } from '../src/bt/dbus/server.js'
import {
  ERROR, GATT_CHARACTERISTIC_IFACE, GATT_DESCRIPTOR_IFACE, GATT_MANAGER_IFACE, GATT_SERVICE_IFACE,
  OBJECT_MANAGER, PROPERTIES, BLUEZ_NAME,
} from '../src/bt/dbus/names.js'
import { create_gatt_manager } from '../src/bt/gatt_manager.js'
import {
  flags_from_properties, normalize_gatt_uuid, properties_from_flags, uuid_from_bytes, uuid_text, uuid_to_bytes,
} from '../src/bt/profiles/gatt/index.js'
import { GATT_PROPERTIES } from '../src/bt/profiles/gatt/constants.js'

const v = (signature, value) => ({ signature, value })
const variants = (entries) => new Map(Object.entries(entries))
const settle = () => new Promise((resolve) => {
  setTimeout(resolve, 0)
})

const matches = (rule, message) => {
  if (rule.type !== undefined && rule.type !== message.type) return false
  if (rule.path !== undefined && rule.path !== message.path) return false
  if (rule.interface !== undefined && rule.interface !== message.interface) return false
  if (rule.member !== undefined && rule.member !== message.member) return false
  return true
}

const create_bus = ({ call_handler = null } = {}) => {
  const sent = []
  const calls = []
  const handlers = []
  let serial = 100
  const deliver = async (message) => {
    for (const entry of [...handlers]) {
      if (!matches(entry.rule, message)) continue
      await entry.handler(message)
    }
  }
  return {
    unique_name: ':1.10',
    sent,
    calls,
    on(rule, handler) {
      const entry = { rule, handler }
      handlers.push(entry)
      return () => {
        const at = handlers.indexOf(entry)
        if (at >= 0) handlers.splice(at, 1)
      }
    },
    send(fields) {
      sent.push(fields)
      return sent.length
    },
    emit(fields) {
      sent.push({ type: 'signal', sender: BLUEZ_NAME, ...fields })
      return sent.length
    },
    async call(request) {
      calls.push(request)
      if (typeof call_handler === 'function') {
        const result = await call_handler(request)
        return result instanceof Error ? result : (result ?? [])
      }
      return []
    },
    async pump() {
      return 0
    },
    request_name() {
      return { code: 1 }
    },
    release_name() {
      return { code: 1 }
    },
    async close() {},
    async invoke(fields) {
      const my_serial = serial + 1
      serial = my_serial
      const message = {
        type: 'method_call',
        sender: fields.sender ?? ':1.50',
        path: fields.path,
        interface: fields.interface,
        member: fields.member,
        signature: fields.signature ?? '',
        body: fields.body ?? [],
        serial: my_serial,
      }
      await deliver(message)
      const reply = [...sent].reverse().find((entry) => entry.replySerial === my_serial) ?? null
      return { message, reply }
    },
  }
}

const battery_service = ({ value = Uint8Array.of(1, 2, 3, 4, 5), write = null } = {}) => ({
  services: [
    {
      uuid: '0000180f-0000-1000-8000-00805f9b34fb',
      primary: true,
      characteristics: [
        {
          uuid: '00002a19-0000-1000-8000-00805f9b34fb',
          flags: ['read', 'write', 'notify'],
          value,
          mtu: 64,
          ...(write === null ? {} : { write }),
          descriptors: [
            {
              uuid: '00002902-0000-1000-8000-00805f9b34fb',
              value: Uint8Array.of(0, 0),
            },
          ],
        },
      ],
    },
  ],
})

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
  const app = manager.add_application('/com/example/app', battery_service({
    write: (bytes, options) => {
      writes.push({ bytes: bytes.slice(), offset: options.get('offset')?.value ?? 0 })
      return null
    },
  }))
  assert.ok(!(app instanceof Error), app?.message)
  const service_path = '/com/example/app/service0'
  const char_path = `${service_path}/char0`
  const desc_path = `${char_path}/desc0`

  const managed = await bus.invoke({ path: '/', interface: OBJECT_MANAGER, member: 'GetManagedObjects' })
  const objects = managed.reply.body[0]
  assert.ok(objects.get('/org/bluez/hci0').has(GATT_MANAGER_IFACE))
  assert.deepEqual(objects.get(service_path).get(GATT_SERVICE_IFACE).get('UUID'), v('s', '0000180f-0000-1000-8000-00805f9b34fb'))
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
    path: char_path, interface: GATT_CHARACTERISTIC_IFACE, member: 'ReadValue',
    signature: 'a{sv}', body: [variants({ offset: v('q', 1), mtu: v('q', 4) })],
  })
  assert.equal(sliced.reply.type, 'method_return')
  assert.equal(sliced.reply.signature, 'ay')
  assert.deepEqual(sliced.reply.body[0], Uint8Array.of(2, 3, 4))

  const bad_offset = await bus.invoke({
    path: char_path, interface: GATT_CHARACTERISTIC_IFACE, member: 'ReadValue',
    signature: 'a{sv}', body: [variants({ offset: v('q', 99) })],
  })
  assert.equal(bad_offset.reply.type, 'error')
  assert.equal(bad_offset.reply.errorName, ERROR.InvalidArguments)

  const written = await bus.invoke({
    path: char_path, interface: GATT_CHARACTERISTIC_IFACE, member: 'WriteValue',
    signature: 'aya{sv}', body: [Uint8Array.of(9, 8), variants({ offset: v('q', 2) })],
  })
  assert.equal(written.reply.type, 'method_return')
  assert.deepEqual(writes, [{ bytes: Uint8Array.of(9, 8), offset: 2 }])
  const after_write = await bus.invoke({
    path: char_path, interface: PROPERTIES, member: 'Get', signature: 'ss',
    body: [GATT_CHARACTERISTIC_IFACE, 'Value'],
  })
  assert.deepEqual(after_write.reply.body[0], v('ay', Uint8Array.of(1, 2, 9, 8, 5)))

  const notify = await bus.invoke({
    path: char_path, interface: GATT_CHARACTERISTIC_IFACE, member: 'StartNotify',
  })
  assert.equal(notify.reply.type, 'method_return')
  assert.deepEqual((await bus.invoke({
    path: char_path, interface: PROPERTIES, member: 'Get', signature: 'ss',
    body: [GATT_CHARACTERISTIC_IFACE, 'Notifying'],
  })).reply.body[0], v('b', true))
  server.flush()
  bus.sent.length = 0
  assert.equal(manager.notify_value(char_path, Uint8Array.of(42)), null)
  server.flush()
  const changed = bus.sent.filter((entry) => entry.member === 'PropertiesChanged' &&
    entry.path === char_path && entry.body?.[0] === GATT_CHARACTERISTIC_IFACE)
  assert.ok(changed.some((entry) => entry.body[1].get('Value')?.value[0] === 42))
  await bus.invoke({ path: char_path, interface: GATT_CHARACTERISTIC_IFACE, member: 'StopNotify' })
  assert.equal(manager.application('/com/example/app').app.characteristics[0].notifying, false)

  const descriptor_read = await bus.invoke({
    path: desc_path, interface: GATT_DESCRIPTOR_IFACE, member: 'ReadValue', signature: 'a{sv}', body: [new Map()],
  })
  assert.deepEqual(descriptor_read.reply.body[0], Uint8Array.of(0, 0))
  const descriptor_write = await bus.invoke({
    path: desc_path, interface: GATT_DESCRIPTOR_IFACE, member: 'WriteValue', signature: 'aya{sv}',
    body: [Uint8Array.of(1, 0), new Map()],
  })
  assert.equal(descriptor_write.reply.type, 'method_return')
  assert.deepEqual((await bus.invoke({
    path: desc_path, interface: PROPERTIES, member: 'Get', signature: 'ss',
    body: [GATT_DESCRIPTOR_IFACE, 'Value'],
  })).reply.body[0], v('ay', Uint8Array.of(1, 0)))

  server.stop()
  manager.stop()
})

await test('GattManager1 registers remote applications through ObjectManager and unregisters them', async () => {
  const remote_objects = new Map([
    ['/app/svc0', new Map([
      [GATT_SERVICE_IFACE, new Map([
        ['UUID', v('s', '0000180f-0000-1000-8000-00805f9b34fb')],
        ['Primary', v('b', true)],
        ['Device', v('o', '/org/bluez/hci0')],
        ['Includes', v('ao', [])],
      ])],
    ])],
    ['/app/svc0/c0', new Map([
      [GATT_CHARACTERISTIC_IFACE, new Map([
        ['UUID', v('s', '00002a19-0000-1000-8000-00805f9b34fb')],
        ['Service', v('o', '/app/svc0')],
        ['Value', v('ay', Uint8Array.of(88))],
        ['Flags', v('as', ['read'])],
        ['MTU', v('q', 185)],
      ])],
    ])],
  ])
  const bus = create_bus({
    call_handler: (request) => request.member === 'GetManagedObjects' ? [remote_objects] : Error('unexpected call'),
  })
  const server = create_server({ bus })
  const manager = create_gatt_manager({ path: '/org/bluez/hci0', server, bus })
  server.start()

  const registered = await bus.invoke({
    sender: ':1.77', path: '/org/bluez/hci0', interface: GATT_MANAGER_IFACE, member: 'RegisterApplication',
    signature: 'oa{sv}', body: ['/app', variants({ Role: v('s', 'server') })],
  })
  assert.equal(registered.reply.type, 'method_return')
  const call = bus.calls.find((entry) => entry.member === 'GetManagedObjects')
  assert.deepEqual({
    destination: call.destination, path: call.path, interface: call.interface,
  }, { destination: ':1.77', path: '/app', interface: OBJECT_MANAGER })
  const value = await bus.invoke({
    path: '/app/svc0/c0', interface: PROPERTIES, member: 'Get', signature: 'ss',
    body: [GATT_CHARACTERISTIC_IFACE, 'Value'],
  })
  assert.deepEqual(value.reply.body[0], v('ay', Uint8Array.of(88)))
  const mtu = await bus.invoke({
    path: '/app/svc0/c0', interface: PROPERTIES, member: 'Get', signature: 'ss',
    body: [GATT_CHARACTERISTIC_IFACE, 'MTU'],
  })
  assert.deepEqual(mtu.reply.body[0], v('q', 185))

  const duplicate = await bus.invoke({
    sender: ':1.77', path: '/org/bluez/hci0', interface: GATT_MANAGER_IFACE, member: 'RegisterApplication',
    signature: 'oa{sv}', body: ['/app', new Map()],
  })
  assert.equal(duplicate.reply.errorName, ERROR.AlreadyExists)
  const invalid = await bus.invoke({
    sender: ':1.77', path: '/org/bluez/hci0', interface: GATT_MANAGER_IFACE, member: 'RegisterApplication',
    signature: 'oa{sv}', body: ['not/a/path', new Map()],
  })
  assert.equal(invalid.reply.errorName, ERROR.InvalidArguments)

  const unregistered = await bus.invoke({
    path: '/org/bluez/hci0', interface: GATT_MANAGER_IFACE, member: 'UnregisterApplication',
    signature: 'o', body: ['/app'],
  })
  assert.equal(unregistered.reply.type, 'method_return')
  const gone = await bus.invoke({ path: '/', interface: OBJECT_MANAGER, member: 'GetManagedObjects' })
  assert.equal(gone.reply.body[0].has('/app/svc0'), false)
  const missing = await bus.invoke({
    path: '/org/bluez/hci0', interface: GATT_MANAGER_IFACE, member: 'UnregisterApplication',
    signature: 'o', body: ['/app'],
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
