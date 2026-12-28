import { assert, test } from 'test:runner'
import {
  BNEP_CONTROL,
  BNEP_FILTER_RESPONSE,
  BNEP_RESPONSE,
  BNEP_TYPE,
  BNEP_UUID,
  create_pan_manager,
  decode_bnep,
  encode_ethernet,
  encode_filter_rsp,
  encode_filter_set,
  encode_setup_conn_req,
  encode_setup_conn_rsp,
  format_mac,
  is_pan_device,
  parse_mac,
} from '../src/bt/pan/index.js'
import { create_memory_channel_pair } from '../src/bt/profiles/l2cap.js'
import { create_server } from '../src/bt/dbus/server.js'
import {
  ADAPTER_IFACE,
  BLUEZ_NAME,
  ERROR,
  NETWORK_IFACE,
  NETWORK_SERVER_IFACE,
  OBJECT_MANAGER,
  PROPERTIES,
} from '../src/bt/dbus/names.js'
import { create_service } from '../src/bt/service.js'
import { create_rfkill } from '../src/bt/rfkill.js'
import { MGMT_EV, parse_bdaddr, SETTINGS } from '../src/bt/mgmt/events.js'
import { MGMT_OP } from '../src/bt/mgmt/ops.js'
import { decode_header } from '../src/bt/mgmt/codec.js'
import {
  ADAPTER,
  ADAPTER_PATH,
  ADDRESS,
  concat,
  create_bus,
  create_fake_mgmt,
  create_pan_peer,
  DEVICE_PATH,
  matches,
  pan_eir,
  to_hex,
  v,
} from './bt-pan-helpers.js'
await test('NetworkServer1 and Network1 connect devices over BNEP with injected netdev operations', async () => {
  const bus = create_bus()
  const server = create_server({ bus })
  server.start()
  const peer = create_pan_peer()
  const calls = []
  let next_name = 0
  const ops = {
    open_transport: async (details) => {
      calls.push({ action: 'open_transport', ...details })
      return peer.channel
    },
    create_netdev: async (details) => {
      calls.push({ action: 'create_netdev', ...details })
      next_name += 1
      return { name: `bnep${next_name - 1}`, path: `/net/bnep${next_name - 1}` }
    },
    remove_netdev: async (details) => {
      calls.push({ action: 'remove_netdev', ...details })
      return null
    },
  }
  const manager = create_pan_manager({
    path: ADAPTER_PATH,
    server,
    ops,
    enabled: true,
    now: () => 1000,
  })
  const registered = await bus.invoke({
    path: ADAPTER_PATH,
    interface: NETWORK_SERVER_IFACE,
    member: 'Register',
    signature: 'ss',
    body: [BNEP_UUID.NAP, 'br0'],
  })
  assert.equal(registered.reply.type, 'method_return')
  assert.equal(manager.bridges().get(BNEP_UUID.NAP).bridge, 'br0')
  assert.equal(
    (await bus.invoke({
      path: ADAPTER_PATH,
      interface: NETWORK_SERVER_IFACE,
      member: 'Register',
      signature: 'ss',
      body: [BNEP_UUID.NAP, 'br1'],
    })).reply.errorName,
    ERROR.AlreadyExists,
  )
  assert.equal(
    (await bus.invoke({
      path: ADAPTER_PATH,
      interface: NETWORK_SERVER_IFACE,
      member: 'Register',
      signature: 'ss',
      body: ['not-pan', 'br0'],
    })).reply.errorName,
    ERROR.InvalidArguments,
  )
  assert.equal(
    (await bus.invoke({
      path: ADAPTER_PATH,
      interface: NETWORK_SERVER_IFACE,
      member: 'Unregister',
      signature: 's',
      body: [BNEP_UUID.NAP],
    })).reply.type,
    'method_return',
  )
  assert.equal(
    (await bus.invoke({
      path: ADAPTER_PATH,
      interface: NETWORK_SERVER_IFACE,
      member: 'Unregister',
      signature: 's',
      body: [BNEP_UUID.NAP],
    })).reply.errorName,
    ERROR.DoesNotExist,
  )

  server.add_interface(DEVICE_PATH, NETWORK_IFACE, manager.interface_for(ADDRESS, DEVICE_PATH))
  const connected = await bus.invoke({
    path: DEVICE_PATH,
    interface: NETWORK_IFACE,
    member: 'Connect',
    signature: 's',
    body: [BNEP_UUID.NAP],
  })
  assert.equal(connected.reply.type, 'method_return')
  assert.equal(connected.reply.signature, 'o')
  assert.deepEqual(connected.reply.body, ['/net/bnep0'])
  assert.equal(peer.received.length, 1)
  assert.equal(peer.received[0].destination_uuid, BNEP_UUID.NAP)
  assert.equal(peer.received[0].source_uuid, BNEP_UUID.PANU)
  const open = calls.find((entry) => entry.action === 'open_transport')
  assert.deepEqual({
    address: open.address,
    psm: open.psm,
    uuid: open.uuid,
  }, { address: ADDRESS, psm: 15, uuid: BNEP_UUID.NAP })
  const created = calls.find((entry) => entry.action === 'create_netdev')
  assert.equal(created.name, 'bnep0')
  assert.equal(created.address, ADDRESS)
  assert.equal(created.uuid, BNEP_UUID.NAP)
  assert.equal(created.local_uuid, BNEP_UUID.PANU)

  const connected_prop = await bus.invoke({
    path: DEVICE_PATH,
    interface: PROPERTIES,
    member: 'Get',
    signature: 'ss',
    body: [NETWORK_IFACE, 'Connected'],
  })
  assert.deepEqual(connected_prop.reply.body[0], v('b', true))
  const iface_prop = await bus.invoke({
    path: DEVICE_PATH,
    interface: PROPERTIES,
    member: 'Get',
    signature: 'ss',
    body: [NETWORK_IFACE, 'Interface'],
  })
  assert.deepEqual(iface_prop.reply.body[0], v('s', 'bnep0'))
  const uuid_prop = await bus.invoke({
    path: DEVICE_PATH,
    interface: PROPERTIES,
    member: 'Get',
    signature: 'ss',
    body: [NETWORK_IFACE, 'UUID'],
  })
  assert.deepEqual(uuid_prop.reply.body[0], v('s', BNEP_UUID.NAP))

  const duplicate = await bus.invoke({
    path: DEVICE_PATH,
    interface: NETWORK_IFACE,
    member: 'Connect',
    signature: 's',
    body: [BNEP_UUID.NAP],
  })
  assert.equal(duplicate.reply.errorName, ERROR.AlreadyExists)
  const bad_uuid = await bus.invoke({
    path: DEVICE_PATH,
    interface: NETWORK_IFACE,
    member: 'Connect',
    signature: 's',
    body: ['nope'],
  })
  assert.equal(bad_uuid.reply.errorName, ERROR.InvalidArguments)
  const disconnected = await bus.invoke({
    path: DEVICE_PATH,
    interface: NETWORK_IFACE,
    member: 'Disconnect',
  })
  assert.equal(disconnected.reply.type, 'method_return')
  const removed = calls.find((entry) => entry.action === 'remove_netdev')
  assert.equal(removed.name, 'bnep0')
  assert.equal(peer.channel.closed(), true)
  const after = await bus.invoke({
    path: DEVICE_PATH,
    interface: NETWORK_IFACE,
    member: 'Disconnect',
  })
  assert.equal(after.reply.errorName, ERROR.NotConnected)
  assert.equal(is_pan_device({ uuids: [BNEP_UUID.PANU] }), true)
  assert.equal(is_pan_device({ uuids: ['0000110b-0000-1000-8000-00805f9b34fb'] }), false)
  await manager.stop()
  server.stop()
})
await test('PAN is disabled unless the opt-in flag is set', async () => {
  const bus = create_bus()
  const server = create_server({ bus })
  const manager = create_pan_manager({ path: ADAPTER_PATH, server, ops: {}, enabled: false })
  const connected = await manager.connect(ADDRESS, BNEP_UUID.NAP)
  assert.equal(connected.name, ERROR.NotSupported)
  assert.equal(manager.connections().size, 0)
  server.stop()
})
await test('service exposes Network1 on PAN devices and NetworkServer1 only when PAN is enabled', async () => {
  const bus = create_bus()
  const now = () => 1000
  const service = create_service({
    bus,
    client: create_fake_mgmt(),
    store: null,
    now,
    config: { enable_pan: true },
    rfkill: create_rfkill({ read: () => [], now }),
  })
  assert.equal(await service.start(), true)
  await service.tick()
  service.handle_event({
    event: MGMT_EV.DEVICE_FOUND,
    index: 0,
    address: ADDRESS,
    address_type: 0,
    rssi: -50,
    flags: 0,
    eir: pan_eir(),
  })
  await service.tick()
  const managed = await bus.invoke({ path: '/', interface: OBJECT_MANAGER, member: 'GetManagedObjects' })
  const objects = managed.reply.body[0]
  assert.ok(objects.get(ADAPTER_PATH).has(ADAPTER_IFACE))
  assert.ok(objects.get(ADAPTER_PATH).has(NETWORK_SERVER_IFACE))
  assert.ok(objects.get(DEVICE_PATH).has(NETWORK_IFACE))
  const uuid = await bus.invoke({
    path: DEVICE_PATH,
    interface: PROPERTIES,
    member: 'Get',
    signature: 'ss',
    body: [NETWORK_IFACE, 'UUID'],
  })
  assert.deepEqual(uuid.reply.body[0], v('s', ''))
  await service.stop()
})
