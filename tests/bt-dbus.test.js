import { assert, test } from 'test:runner'
import { create_server } from '../src/bt/dbus/server.js'
import {
  ADAPTER_IFACE,
  bluez_error,
  DBUS_IFACE,
  DBUS_PATH,
  ERROR,
  INTROSPECTABLE,
  OBJECT_MANAGER,
  PROPERTIES,
} from '../src/bt/dbus/names.js'
import { adapter_path, address_from_device_path, device_path, normalize_address } from '../src/bt/dbus/objects.js'

const settle = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 0)
  })

const variant = (signature, value) => ({ signature, value })
const props_map = (entries) => new Map(Object.entries(entries))

const matches = (rule, message) => {
  if (rule.type !== undefined && rule.type !== message.type) return false
  if (rule.path !== undefined && rule.path !== message.path) return false
  if (rule.interface !== undefined && rule.interface !== message.interface) return false
  if (rule.member !== undefined && rule.member !== message.member) return false
  if (rule.path_namespace !== undefined && !`${message.path}/`.startsWith(`${rule.path_namespace}/`)) return false
  return true
}

const create_bus = () => {
  const sent = []
  const handlers = []
  let serial = 100

  const deliver = async (message) => {
    for (const entry of [...handlers]) {
      if (!matches(entry.rule, message)) continue
      await entry.handler(message)
    }
  }

  const bus = {
    unique_name: ':1.10',
    sent,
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
      sent.push({ type: 'signal', ...fields })
      return sent.length
    },
    async call() {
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
    async invoke(fields) {
      serial += 1
      const message = {
        type: 'method_call',
        sender: fields.sender ?? ':1.50',
        path: fields.path,
        interface: fields.interface,
        member: fields.member,
        signature: fields.signature ?? '',
        body: fields.body ?? [],
        serial,
      }
      await deliver(message)
      const reply = sent.find((entry) => entry.replySerial === serial)
      return { message, reply }
    },
    async signal(fields) {
      await deliver({
        type: 'signal',
        sender: fields.sender ?? ':1.1',
        path: fields.path,
        interface: fields.interface,
        member: fields.member,
        signature: fields.signature ?? '',
        body: fields.body ?? [],
        serial: 1,
      })
    },
    handler_count: () => handlers.length,
  }
  return bus
}

const add_demo = (server, state) => {
  server.add_interface('/demo', 'com.example.Demo', {
    properties: {
      Name: { signature: 's', get: () => 'demo' },
      Count: {
        signature: 'u',
        get: () => state.count,
        set: (value) => {
          if (value > 10) return bluez_error('InvalidArguments', 'too big')
          state.count = value
          return null
        },
      },
    },
    methods: {
      Add: {
        in: 'u',
        out: 'u',
        handler: async (message) => ({ signature: 'u', body: [state.count + message.body[0]] }),
      },
      Fail: { in: '', out: '', handler: () => bluez_error('Rejected', 'no way') },
    },
    signals: {},
  })
}

await test('ObjectManager GetManagedObjects, Properties and Introspectable serve exact shapes', async () => {
  const bus = create_bus()
  const server = create_server({ bus })
  const state = { count: 2 }
  add_demo(server, state)
  server.start()

  const objects = await bus.invoke({ path: '/', interface: OBJECT_MANAGER, member: 'GetManagedObjects' })
  assert.equal(objects.reply.type, 'method_return')
  assert.equal(objects.reply.signature, 'a{oa{sa{sv}}}')
  const managed = objects.reply.body[0]
  assert.ok(managed instanceof Map)
  assert.ok(managed.has('/demo'))
  const demo = managed.get('/demo').get('com.example.Demo')
  assert.deepEqual(demo.get('Name'), variant('s', 'demo'))
  assert.deepEqual(demo.get('Count'), variant('u', 2))

  const got = await bus.invoke({
    path: '/demo',
    interface: PROPERTIES,
    member: 'Get',
    signature: 'ss',
    body: ['com.example.Demo', 'Name'],
  })
  assert.equal(got.reply.signature, 'v')
  assert.deepEqual(got.reply.body[0], variant('s', 'demo'))

  const all = await bus.invoke({
    path: '/demo',
    interface: PROPERTIES,
    member: 'GetAll',
    signature: 's',
    body: ['com.example.Demo'],
  })
  assert.equal(all.reply.signature, 'a{sv}')
  assert.deepEqual(all.reply.body[0], props_map({ Name: variant('s', 'demo'), Count: variant('u', 2) }))

  const introspect = await bus.invoke({
    path: '/demo',
    interface: INTROSPECTABLE,
    member: 'Introspect',
  })
  assert.equal(introspect.reply.signature, 's')
  const xml = introspect.reply.body[0]
  assert.ok(xml.includes('<interface name="com.example.Demo">'))
  assert.ok(xml.includes('<property name="Name" type="s" access="read"/>'))
  assert.ok(xml.includes('<property name="Count" type="u" access="readwrite"/>'))
  assert.ok(xml.includes('<method name="Add">'))
  assert.ok(xml.includes('<interface name="org.freedesktop.DBus.Properties">'))
  assert.ok(xml.includes('<interface name="org.freedesktop.DBus.Introspectable">'))

  const add = await bus.invoke({
    path: '/demo',
    interface: 'com.example.Demo',
    member: 'Add',
    signature: 'u',
    body: [5],
  })
  assert.deepEqual(add.reply.body, [7])

  const root_introspect = await bus.invoke({ path: '/', interface: INTROSPECTABLE, member: 'Introspect' })
  assert.ok(root_introspect.reply.body[0].includes('<interface name="org.freedesktop.DBus.ObjectManager">'))
  assert.ok(root_introspect.reply.body[0].includes('<node name="demo"/>'))
  server.stop()
  assert.equal(bus.handler_count(), 0)
})

await test('Properties.Set updates values, coalesces PropertiesChanged and maps errors', async () => {
  const bus = create_bus()
  const server = create_server({ bus })
  const state = { count: 2 }
  add_demo(server, state)
  server.start()
  server.flush()

  const set = await bus.invoke({
    path: '/demo',
    interface: PROPERTIES,
    member: 'Set',
    signature: 'ssv',
    body: ['com.example.Demo', 'Count', variant('u', 4)],
  })
  assert.equal(set.reply.type, 'method_return')
  assert.equal(set.reply.signature, '')
  assert.equal(state.count, 4)
  const set_again = await bus.invoke({
    path: '/demo',
    interface: PROPERTIES,
    member: 'Set',
    signature: 'ssv',
    body: ['com.example.Demo', 'Count', variant('u', 7)],
  })
  assert.equal(set_again.reply.type, 'method_return')
  const flushed = server.flush()
  assert.equal(flushed, 1)
  const changed = bus.sent.filter((entry) => entry.member === 'PropertiesChanged')
  assert.equal(changed.length, 1)
  assert.deepEqual(changed[0].body, ['com.example.Demo', props_map({ Count: variant('u', 7) }), []])
  assert.equal(changed[0].path, '/demo')
  assert.equal(changed[0].interface, PROPERTIES)

  const read_only = await bus.invoke({
    path: '/demo',
    interface: PROPERTIES,
    member: 'Set',
    signature: 'ssv',
    body: ['com.example.Demo', 'Name', variant('s', 'nope')],
  })
  assert.equal(read_only.reply.type, 'error')
  assert.equal(read_only.reply.errorName, ERROR.InvalidArgs)

  const bad_type = await bus.invoke({
    path: '/demo',
    interface: PROPERTIES,
    member: 'Set',
    signature: 'ssv',
    body: ['com.example.Demo', 'Count', variant('s', '4')],
  })
  assert.equal(bad_type.reply.errorName, ERROR.InvalidArguments)

  const handler_error = await bus.invoke({
    path: '/demo',
    interface: PROPERTIES,
    member: 'Set',
    signature: 'ssv',
    body: ['com.example.Demo', 'Count', variant('u', 11)],
  })
  assert.equal(handler_error.reply.type, 'error')
  assert.equal(handler_error.reply.errorName, ERROR.InvalidArguments)
  assert.deepEqual(handler_error.reply.body, ['too big'])

  const method_error = await bus.invoke({ path: '/demo', interface: 'com.example.Demo', member: 'Fail' })
  assert.equal(method_error.reply.errorName, ERROR.Rejected)
  assert.deepEqual(method_error.reply.body, ['no way'])

  const unknown = await bus.invoke({ path: '/demo', interface: 'com.example.Demo', member: 'Nope' })
  assert.equal(unknown.reply.type, 'error')
  assert.equal(unknown.reply.errorName, ERROR.UnknownMethod)
  const unknown_path = await bus.invoke({ path: '/ghost', interface: 'com.example.Demo', member: 'Add' })
  assert.equal(unknown_path.reply.errorName, ERROR.UnknownObject)
  const bad_args = await bus.invoke({
    path: '/demo',
    interface: 'com.example.Demo',
    member: 'Add',
    signature: '',
    body: [],
  })
  assert.equal(bad_args.reply.errorName, ERROR.InvalidArguments)
  server.stop()
})

await test('InterfacesAdded, InterfacesRemoved and PropertiesChanged coalesce per flush', async () => {
  const bus = create_bus()
  const server = create_server({ bus })
  let value = 'a'
  const definition = () => ({
    properties: { Value: { signature: 's', get: () => value } },
    methods: {},
    signals: {},
  })
  server.start()

  server.add_interface('/org/bluez/hci0', ADAPTER_IFACE, definition())
  value = 'b'
  server.notify('/org/bluez/hci0', ADAPTER_IFACE, 'Value')
  assert.equal(server.flush(), 1)
  const added = bus.sent.find((entry) => entry.member === 'InterfacesAdded')
  assert.equal(added.path, '/')
  assert.equal(added.interface, OBJECT_MANAGER)
  assert.equal(added.signature, 'oa{sa{sv}}')
  assert.equal(added.body[0], '/org/bluez/hci0')
  assert.deepEqual(added.body[1].get(ADAPTER_IFACE).get('Value'), variant('s', 'b'))
  assert.equal(bus.sent.filter((entry) => entry.member === 'PropertiesChanged').length, 0)

  value = 'c'
  server.notify('/org/bluez/hci0', ADAPTER_IFACE, ['Value'])
  value = 'd'
  server.notify('/org/bluez/hci0', ADAPTER_IFACE, ['Value'])
  assert.equal(server.flush(), 1)
  const changed = bus.sent.filter((entry) => entry.member === 'PropertiesChanged')
  assert.equal(changed.length, 1)
  assert.deepEqual(changed[0].body, [ADAPTER_IFACE, props_map({ Value: variant('s', 'd') }), []])

  server.add_interface('/ghost', 'com.example.Ghost', definition())
  server.remove_object('/ghost')
  assert.equal(server.flush(), 0)

  server.remove_interface('/org/bluez/hci0', ADAPTER_IFACE)
  assert.equal(server.flush(), 1)
  const removed = bus.sent.find((entry) => entry.member === 'InterfacesRemoved')
  assert.equal(removed.signature, 'oas')
  assert.deepEqual(removed.body, ['/org/bluez/hci0', [ADAPTER_IFACE]])
  server.stop()
})

await test('BlueZ path mapping formats adapter and dev_ paths and parses addresses back', () => {
  assert.equal(normalize_address(' aa:bb:cc:dd:ee:ff '), 'AA:BB:CC:DD:EE:FF')
  assert.equal(normalize_address('nope'), null)
  assert.equal(adapter_path(0), '/org/bluez/hci0')
  assert.equal(adapter_path(2), '/org/bluez/hci2')
  const path = device_path('/org/bluez/hci0', 'aa:bb:cc:dd:ee:ff')
  assert.equal(path, '/org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF')
  assert.equal(address_from_device_path(path), 'AA:BB:CC:DD:EE:FF')
  assert.equal(address_from_device_path('/org/bluez/hci0/dev_bad'), null)
  assert.equal(device_path('/org/bluez/hci0', 'bad'), null)
})

await test('NameOwnerChanged delivers client disconnects to every registered handler', async () => {
  const bus = create_bus()
  const server = create_server({ bus })
  const gone = []
  const off = server.on_disconnect((name) => gone.push(name))
  server.on_disconnect((name) => gone.push(`second:${name}`))
  server.start()
  await bus.signal({
    path: DBUS_PATH,
    interface: DBUS_IFACE,
    member: 'NameOwnerChanged',
    signature: 'sss',
    body: [':1.9', ':', ''],
  })
  await settle()
  assert.deepEqual(gone, [':1.9', 'second::1.9'])
  await bus.signal({
    path: DBUS_PATH,
    interface: DBUS_IFACE,
    member: 'NameOwnerChanged',
    signature: 'sss',
    body: [':1.10', '', ':1.10'],
  })
  await settle()
  assert.equal(gone.length, 2)
  off()
  await bus.signal({
    path: DBUS_PATH,
    interface: DBUS_IFACE,
    member: 'NameOwnerChanged',
    signature: 'sss',
    body: [':1.11', ':', ''],
  })
  await settle()
  assert.equal(gone.length, 3)
  server.stop()
})
