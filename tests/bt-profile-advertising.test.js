import { assert, test } from 'test:runner'
import { create_server } from '../src/bt/dbus/server.js'
import {
  ADAPTER_IFACE,
  BLUEZ_NAME,
  BLUEZ_PATH,
  ERROR,
  GATT_MANAGER_IFACE,
  LE_ADVERTISEMENT_IFACE,
  LE_ADVERTISING_MANAGER_IFACE,
  OBJECT_MANAGER,
  PROFILE_MANAGER_IFACE,
  PROPERTIES,
} from '../src/bt/dbus/names.js'
import { create_profile_manager } from '../src/bt/profile_manager.js'
import { create_advertising_manager } from '../src/bt/advertising.js'
import { create_service } from '../src/bt/service.js'
import { create_rfkill } from '../src/bt/rfkill.js'
import { MGMT_EV, parse_bdaddr, SETTINGS } from '../src/bt/mgmt/events.js'
import { MGMT_OP } from '../src/bt/mgmt/ops.js'
import { decode_header } from '../src/bt/mgmt/codec.js'

const v = (signature, value) => ({ signature, value })
const variants = (entries) => new Map(Object.entries(entries))
const ADAPTER = 'BC:76:70:1A:2B:3C'
const ADAPTER_PATH = '/org/bluez/hci0'
const the_error = (error) => error

const matches = (rule, message) => {
  if (rule.type !== undefined && rule.type !== message.type) return false
  if (rule.path !== undefined && rule.path !== message.path) return false
  if (rule.interface !== undefined && rule.interface !== message.interface) return false
  if (rule.member !== undefined && rule.member !== message.member) return false
  return true
}

const create_bus = () => {
  const sent = []
  const calls = []
  const names = []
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
    names,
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
      return []
    },
    async pump() {
      return 0
    },
    request_name(name, flags) {
      names.push({ name, flags })
      return { code: 1 }
    },
    release_name(name) {
      names.push({ name, released: true })
      return { code: 1 }
    },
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

const create_fake_mgmt = () => {
  const info = new Uint8Array(280)
  info.set(parse_bdaddr(ADAPTER), 0)
  const view = new DataView(info.buffer)
  info[6] = 0x0b
  view.setUint16(7, 0x000f, true)
  view.setUint32(9, 0x000fffff, true)
  view.setUint32(13, SETTINGS.POWERED | SETTINGS.CONNECTABLE | SETTINGS.BONDABLE, true)
  info.set(new TextEncoder().encode('dominux'), 20)
  const reply = (opcode, index, data = new Uint8Array(0)) => ({
    event: MGMT_EV.CMD_COMPLETE,
    index,
    opcode,
    status: 0,
    error: null,
    data,
  })
  const u16le = (value) => Uint8Array.of(value & 0xff, (value >> 8) & 0xff)
  return {
    start: () => true,
    close: () => {},
    tick: () => {},
    async request(frame) {
      const header = decode_header(frame)
      if (header.opcode === MGMT_OP.READ_VERSION) return reply(header.opcode, header.index, Uint8Array.of(0x0b, 0, 0))
      if (header.opcode === MGMT_OP.READ_COMMANDS) return reply(header.opcode, header.index, new Uint8Array(8))
      if (header.opcode === MGMT_OP.READ_INDEX_LIST) {
        return reply(header.opcode, header.index, Uint8Array.of(1, 0, 0, 0))
      }
      if (header.opcode === MGMT_OP.READ_INFO) return reply(header.opcode, header.index, info)
      return reply(header.opcode, header.index)
    },
  }
}

await test('ProfileManager1 registers and unregisters profiles with UUID, options and RFCOMM channel', async () => {
  const bus = create_bus()
  const server = create_server({ bus })
  const manager = create_profile_manager({ path: BLUEZ_PATH, server, bus, now: () => 1000 })
  server.start()

  const registered = await bus.invoke({
    sender: ':1.60',
    path: BLUEZ_PATH,
    interface: PROFILE_MANAGER_IFACE,
    member: 'RegisterProfile',
    signature: 'osa{sv}',
    body: [
      '/com/example/hfp',
      '111E',
      variants({
        Role: v('s', 'server'),
        Channel: v('q', 2),
        PSM: v('q', 3),
        AutoConnect: v('b', true),
        RequiresAuthentication: v('b', true),
        Name: v('s', 'HFP'),
        ServiceRecord: v('s', '<record/>'),
      }),
    ],
  })
  assert.equal(registered.reply.type, 'method_return')
  const profile = manager.profiles().get('/com/example/hfp')
  assert.equal(profile.uuid, '0000111e-0000-1000-8000-00805f9b34fb')
  assert.equal(profile.role, 'server')
  assert.equal(profile.channel, 2)
  assert.equal(profile.psm, 3)
  assert.equal(profile.auto_connect, true)
  assert.equal(profile.requires_authentication, true)
  assert.equal(profile.name, 'HFP')
  assert.equal(profile.service_record, '<record/>')
  assert.equal(manager.profile_for_uuid('111e', 'server').path, '/com/example/hfp')

  const duplicate = await bus.invoke({
    path: BLUEZ_PATH,
    interface: PROFILE_MANAGER_IFACE,
    member: 'RegisterProfile',
    signature: 'osa{sv}',
    body: ['/com/example/hfp', '111E', new Map()],
  })
  assert.equal(duplicate.reply.errorName, ERROR.AlreadyExists)
  const bad_uuid = await bus.invoke({
    path: BLUEZ_PATH,
    interface: PROFILE_MANAGER_IFACE,
    member: 'RegisterProfile',
    signature: 'osa{sv}',
    body: ['/com/example/x', 'not-a-uuid', new Map()],
  })
  assert.equal(bad_uuid.reply.errorName, ERROR.InvalidArguments)
  const bad_channel = await bus.invoke({
    path: BLUEZ_PATH,
    interface: PROFILE_MANAGER_IFACE,
    member: 'RegisterProfile',
    signature: 'osa{sv}',
    body: ['/com/example/y', '1108', variants({ Channel: v('q', 31) })],
  })
  assert.equal(bad_channel.reply.errorName, ERROR.InvalidArguments)
  const bad_role = await bus.invoke({
    path: BLUEZ_PATH,
    interface: PROFILE_MANAGER_IFACE,
    member: 'RegisterProfile',
    signature: 'osa{sv}',
    body: ['/com/example/z', '1108', variants({ Role: v('s', 'gateway') })],
  })
  assert.equal(bad_role.reply.errorName, ERROR.InvalidArguments)

  const unregistered = await bus.invoke({
    path: BLUEZ_PATH,
    interface: PROFILE_MANAGER_IFACE,
    member: 'UnregisterProfile',
    signature: 'o',
    body: ['/com/example/hfp'],
  })
  assert.equal(unregistered.reply.type, 'method_return')
  const missing = await bus.invoke({
    path: BLUEZ_PATH,
    interface: PROFILE_MANAGER_IFACE,
    member: 'UnregisterProfile',
    signature: 'o',
    body: ['/com/example/hfp'],
  })
  assert.equal(missing.reply.errorName, ERROR.DoesNotExist)
  assert.equal(manager.profiles().size, 0)
  server.stop()
})

await test('LEAdvertisingManager1 tracks advertisement lifecycle, properties and Release calls', async () => {
  const bus = create_bus()
  const server = create_server({ bus })
  const manager = create_advertising_manager({ path: ADAPTER_PATH, server, bus, now: () => 1000 })
  server.start()

  const registered = await bus.invoke({
    sender: ':1.61',
    path: ADAPTER_PATH,
    interface: LE_ADVERTISING_MANAGER_IFACE,
    member: 'RegisterAdvertisement',
    signature: 'oa{sv}',
    body: ['/com/example/ad0', variants({ Type: v('s', 'peripheral'), ServiceUUIDs: v('as', ['180d']) })],
  })
  assert.equal(registered.reply.type, 'method_return')
  const active = await bus.invoke({
    path: ADAPTER_PATH,
    interface: PROPERTIES,
    member: 'Get',
    signature: 'ss',
    body: [LE_ADVERTISING_MANAGER_IFACE, 'ActiveInstances'],
  })
  assert.deepEqual(active.reply.body[0], v('y', 1))
  const supported = await bus.invoke({
    path: ADAPTER_PATH,
    interface: PROPERTIES,
    member: 'GetAll',
    signature: 's',
    body: [LE_ADVERTISING_MANAGER_IFACE],
  })
  assert.deepEqual(supported.reply.body[0].get('SupportedInstances'), v('y', 5))
  assert.ok(supported.reply.body[0].get('SupportedIncludes').value.includes('tx-power'))
  assert.ok(supported.reply.body[0].get('SupportedSecondaryChannels').value.includes('1M'))
  assert.ok(supported.reply.body[0].get('SupportedCapabilities').value instanceof Map)

  const duplicate = await bus.invoke({
    sender: ':1.61',
    path: ADAPTER_PATH,
    interface: LE_ADVERTISING_MANAGER_IFACE,
    member: 'RegisterAdvertisement',
    signature: 'oa{sv}',
    body: ['/com/example/ad0', new Map()],
  })
  assert.equal(duplicate.reply.errorName, ERROR.AlreadyExists)
  const invalid = await bus.invoke({
    path: ADAPTER_PATH,
    interface: LE_ADVERTISING_MANAGER_IFACE,
    member: 'RegisterAdvertisement',
    signature: 'oa{sv}',
    body: ['relative', new Map()],
  })
  assert.equal(invalid.reply.errorName, ERROR.InvalidArguments)

  const unregistered = await bus.invoke({
    path: ADAPTER_PATH,
    interface: LE_ADVERTISING_MANAGER_IFACE,
    member: 'UnregisterAdvertisement',
    signature: 'o',
    body: ['/com/example/ad0'],
  })
  assert.equal(unregistered.reply.type, 'method_return')
  const release = bus.calls.find((entry) => entry.member === 'Release')
  assert.deepEqual({
    destination: release.destination,
    path: release.path,
    interface: release.interface,
  }, { destination: ':1.61', path: '/com/example/ad0', interface: LE_ADVERTISEMENT_IFACE })
  const after = await bus.invoke({
    path: ADAPTER_PATH,
    interface: PROPERTIES,
    member: 'Get',
    signature: 'ss',
    body: [LE_ADVERTISING_MANAGER_IFACE, 'ActiveInstances'],
  })
  assert.deepEqual(after.reply.body[0], v('y', 0))
  const missing = await bus.invoke({
    path: ADAPTER_PATH,
    interface: LE_ADVERTISING_MANAGER_IFACE,
    member: 'UnregisterAdvertisement',
    signature: 'o',
    body: ['/com/example/ad0'],
  })
  assert.equal(missing.reply.errorName, ERROR.DoesNotExist)

  let released = 0
  const local = manager.create_advertisement('/com/example/ad1', {
    Type: 'broadcast',
    ServiceUUIDs: ['180f'],
    Includes: ['tx-power'],
  }, () => {
    released += 1
  })
  assert.ok(!(local instanceof Error), local?.message)
  assert.equal(
    manager.advertise('/com/example/ad1', {
      Type: 'broadcast',
      ServiceUUIDs: ['180f'],
      Includes: ['tx-power'],
    }) instanceof Error,
    false,
  )
  const managed = await bus.invoke({ path: '/', interface: OBJECT_MANAGER, member: 'GetManagedObjects' })
  const ad_props = managed.reply.body[0].get('/com/example/ad1').get(LE_ADVERTISEMENT_IFACE)
  assert.deepEqual(ad_props.get('Type'), v('s', 'broadcast'))
  assert.deepEqual(ad_props.get('ServiceUUIDs'), v('as', ['180f']))
  await bus.invoke({
    path: ADAPTER_PATH,
    interface: LE_ADVERTISING_MANAGER_IFACE,
    member: 'UnregisterAdvertisement',
    signature: 'o',
    body: ['/com/example/ad1'],
  })
  assert.equal(released, 1)
  assert.equal(local.active, false)
  server.stop()
  manager.stop()
})

await test('service publishes GattManager1, LEAdvertisingManager1 and ProfileManager1', async () => {
  const bus = create_bus()
  const now = () => 1000
  const service = create_service({
    bus,
    client: create_fake_mgmt(),
    store: null,
    now,
    rfkill: create_rfkill({ read: () => [], now }),
  })
  assert.equal(await service.start(), true)
  await service.tick()
  const managed = await bus.invoke({ path: '/', interface: OBJECT_MANAGER, member: 'GetManagedObjects' })
  const adapter = managed.reply.body[0].get(ADAPTER_PATH)
  assert.ok(adapter.has(ADAPTER_IFACE))
  assert.ok(adapter.has(GATT_MANAGER_IFACE))
  assert.ok(adapter.has(LE_ADVERTISING_MANAGER_IFACE))
  const profile = await bus.invoke({
    path: BLUEZ_PATH,
    interface: PROFILE_MANAGER_IFACE,
    member: 'UnregisterProfile',
    signature: 'o',
    body: ['/missing'],
  })
  assert.equal(profile.reply.errorName, ERROR.DoesNotExist)
  await service.stop()
})
