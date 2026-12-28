import { test, assert } from 'test:runner'
import {
  BNEP_CONTROL, BNEP_FILTER_RESPONSE, BNEP_RESPONSE, BNEP_TYPE, BNEP_UUID,
  create_pan_manager, decode_bnep, encode_ethernet, encode_filter_rsp, encode_filter_set,
  encode_setup_conn_req, encode_setup_conn_rsp, format_mac, is_pan_device, parse_mac,
} from '../src/bt/pan/index.js'
import { create_memory_channel_pair } from '../src/bt/profiles/l2cap.js'
import { create_server } from '../src/bt/dbus/server.js'
import {
  ADAPTER_IFACE, BLUEZ_NAME, ERROR, NETWORK_IFACE, NETWORK_SERVER_IFACE, OBJECT_MANAGER, PROPERTIES,
} from '../src/bt/dbus/names.js'
import { create_service } from '../src/bt/service.js'
import { create_rfkill } from '../src/bt/rfkill.js'
import { MGMT_EV, SETTINGS, parse_bdaddr } from '../src/bt/mgmt/events.js'
import { MGMT_OP } from '../src/bt/mgmt/ops.js'
import { decode_header } from '../src/bt/mgmt/codec.js'

const ADDRESS = '11:22:33:44:55:66'
const DEVICE_PATH = '/org/bluez/hci0/dev_11_22_33_44_55_66'
const ADAPTER_PATH = '/org/bluez/hci0'
const ADAPTER = 'BC:76:70:1A:2B:3C'
const v = (signature, value) => ({ signature, value })
const to_hex = (bytes) => [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
const concat = (parts) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

const matches = (rule, message) => {
  if (rule.type !== undefined && rule.type !== message.type) return false
  if (rule.path !== undefined && rule.path !== message.path) return false
  if (rule.interface !== undefined && rule.interface !== message.interface) return false
  if (rule.member !== undefined && rule.member !== message.member) return false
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
  return {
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
      sent.push({ type: 'signal', sender: BLUEZ_NAME, ...fields })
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
      return { message, reply: [...sent].reverse().find((entry) => entry.replySerial === my_serial) ?? null }
    },
  }
}

await test('BNEP codec matches setup, filter and ethernet frame fixtures', () => {
  const request = encode_setup_conn_req({ destination_uuid: BNEP_UUID.NAP, source_uuid: BNEP_UUID.PANU })
  assert.equal(to_hex(request), '01010211161115')
  const decoded_request = decode_bnep(request)
  assert.equal(decoded_request.control, BNEP_CONTROL.SETUP_CONN_REQ)
  assert.equal(decoded_request.destination_uuid, BNEP_UUID.NAP)
  assert.equal(decoded_request.source_uuid, BNEP_UUID.PANU)
  assert.equal(decoded_request.uuid_size, 2)

  const response = encode_setup_conn_rsp(BNEP_RESPONSE.SUCCESS)
  assert.equal(to_hex(response), '01020000')
  assert.equal(decode_bnep(response).code, BNEP_RESPONSE.SUCCESS)
  const denied = encode_setup_conn_rsp(BNEP_RESPONSE.NOT_ALLOWED)
  assert.equal(decode_bnep(denied).code, BNEP_RESPONSE.NOT_ALLOWED)

  const filter = encode_filter_set({ ranges: [{ start: 0x0800, end: 0x0806 }, { start: 0x86dd, end: 0x86dd }] })
  assert.equal(to_hex(filter), '010300080800080686dd86dd')
  const decoded_filter = decode_bnep(filter)
  assert.deepEqual(decoded_filter.ranges, [{ start: 0x0800, end: 0x0806 }, { start: 0x86dd, end: 0x86dd }])
  assert.equal(to_hex(encode_filter_rsp(BNEP_CONTROL.FILTER_MULTI_ADDR_RSP, BNEP_FILTER_RESPONSE.SUCCESS)),
    '01060000')

  const frame = encode_ethernet({
    destination: 'ff:ff:ff:ff:ff:ff', source: '00:11:22:33:44:55',
    ether_type: 0x0800, payload: Uint8Array.of(0x45, 0x00),
  })
  assert.equal(to_hex(frame), '00ffffffffffff00112233445508004500')
  const decoded_frame = decode_bnep(frame)
  assert.deepEqual({
    destination: decoded_frame.destination, source: decoded_frame.source,
    ether_type: decoded_frame.ether_type, payload: [...decoded_frame.payload],
  }, { destination: 'ff:ff:ff:ff:ff:ff', source: '00:11:22:33:44:55', ether_type: 0x0800, payload: [0x45, 0x00] })
  const compressed = encode_ethernet({
    destination: 'ff:ff:ff:ff:ff:ff', source: '00:11:22:33:44:55',
    ether_type: 0x86dd, payload: Uint8Array.of(0x60), compressed: 'both',
  })
  assert.equal(to_hex(compressed), '0286dd60')
  const decoded_compressed = decode_bnep(compressed)
  assert.equal(decoded_compressed.ether_type, 0x86dd)
  assert.equal(decoded_compressed.compressed, true)
  assert.equal(decoded_compressed.destination, null)
  assert.equal(format_mac(parse_mac('00:11:22:33:44:55')), '00:11:22:33:44:55')
  assert.ok(parse_mac('bad') instanceof Error)
  assert.ok(decode_bnep(Uint8Array.of(0x09)) instanceof Error)
  assert.ok(decode_bnep(Uint8Array.of(BNEP_TYPE.CONTROL, BNEP_CONTROL.SETUP_CONN_REQ, 2, 0)) instanceof Error)
})

const create_pan_peer = () => {
  const [pan_channel, peer_channel] = create_memory_channel_pair()
  const received = []
  let buffer = new Uint8Array(0)
  peer_channel.on_data((chunk) => {
    buffer = concat([buffer, chunk])
    for (;;) {
      const packet = decode_bnep(buffer)
      if (packet instanceof Error) break
      if (packet.type === 'control' && packet.control === BNEP_CONTROL.SETUP_CONN_REQ) {
        received.push(packet)
        void peer_channel.send(encode_setup_conn_rsp(BNEP_RESPONSE.SUCCESS))
      }
      buffer = new Uint8Array(0)
      break
    }
  })
  return { channel: pan_channel, peer: peer_channel, received }
}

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
    path: ADAPTER_PATH, server, ops, enabled: true, now: () => 1000,
  })
  const registered = await bus.invoke({
    path: ADAPTER_PATH, interface: NETWORK_SERVER_IFACE, member: 'Register',
    signature: 'ss', body: [BNEP_UUID.NAP, 'br0'],
  })
  assert.equal(registered.reply.type, 'method_return')
  assert.equal(manager.bridges().get(BNEP_UUID.NAP).bridge, 'br0')
  assert.equal((await bus.invoke({
    path: ADAPTER_PATH, interface: NETWORK_SERVER_IFACE, member: 'Register',
    signature: 'ss', body: [BNEP_UUID.NAP, 'br1'],
  })).reply.errorName, ERROR.AlreadyExists)
  assert.equal((await bus.invoke({
    path: ADAPTER_PATH, interface: NETWORK_SERVER_IFACE, member: 'Register',
    signature: 'ss', body: ['not-pan', 'br0'],
  })).reply.errorName, ERROR.InvalidArguments)
  assert.equal((await bus.invoke({
    path: ADAPTER_PATH, interface: NETWORK_SERVER_IFACE, member: 'Unregister',
    signature: 's', body: [BNEP_UUID.NAP],
  })).reply.type, 'method_return')
  assert.equal((await bus.invoke({
    path: ADAPTER_PATH, interface: NETWORK_SERVER_IFACE, member: 'Unregister',
    signature: 's', body: [BNEP_UUID.NAP],
  })).reply.errorName, ERROR.DoesNotExist)

  server.add_interface(DEVICE_PATH, NETWORK_IFACE, manager.interface_for(ADDRESS, DEVICE_PATH))
  const connected = await bus.invoke({
    path: DEVICE_PATH, interface: NETWORK_IFACE, member: 'Connect',
    signature: 's', body: [BNEP_UUID.NAP],
  })
  assert.equal(connected.reply.type, 'method_return')
  assert.equal(connected.reply.signature, 'o')
  assert.deepEqual(connected.reply.body, ['/net/bnep0'])
  assert.equal(peer.received.length, 1)
  assert.equal(peer.received[0].destination_uuid, BNEP_UUID.NAP)
  assert.equal(peer.received[0].source_uuid, BNEP_UUID.PANU)
  const open = calls.find((entry) => entry.action === 'open_transport')
  assert.deepEqual({
    address: open.address, psm: open.psm, uuid: open.uuid,
  }, { address: ADDRESS, psm: 15, uuid: BNEP_UUID.NAP })
  const created = calls.find((entry) => entry.action === 'create_netdev')
  assert.equal(created.name, 'bnep0')
  assert.equal(created.address, ADDRESS)
  assert.equal(created.uuid, BNEP_UUID.NAP)
  assert.equal(created.local_uuid, BNEP_UUID.PANU)

  const connected_prop = await bus.invoke({
    path: DEVICE_PATH, interface: PROPERTIES, member: 'Get', signature: 'ss',
    body: [NETWORK_IFACE, 'Connected'],
  })
  assert.deepEqual(connected_prop.reply.body[0], v('b', true))
  const iface_prop = await bus.invoke({
    path: DEVICE_PATH, interface: PROPERTIES, member: 'Get', signature: 'ss',
    body: [NETWORK_IFACE, 'Interface'],
  })
  assert.deepEqual(iface_prop.reply.body[0], v('s', 'bnep0'))
  const uuid_prop = await bus.invoke({
    path: DEVICE_PATH, interface: PROPERTIES, member: 'Get', signature: 'ss',
    body: [NETWORK_IFACE, 'UUID'],
  })
  assert.deepEqual(uuid_prop.reply.body[0], v('s', BNEP_UUID.NAP))

  const duplicate = await bus.invoke({
    path: DEVICE_PATH, interface: NETWORK_IFACE, member: 'Connect',
    signature: 's', body: [BNEP_UUID.NAP],
  })
  assert.equal(duplicate.reply.errorName, ERROR.AlreadyExists)
  const bad_uuid = await bus.invoke({
    path: DEVICE_PATH, interface: NETWORK_IFACE, member: 'Connect',
    signature: 's', body: ['nope'],
  })
  assert.equal(bad_uuid.reply.errorName, ERROR.InvalidArguments)
  const disconnected = await bus.invoke({
    path: DEVICE_PATH, interface: NETWORK_IFACE, member: 'Disconnect',
  })
  assert.equal(disconnected.reply.type, 'method_return')
  const removed = calls.find((entry) => entry.action === 'remove_netdev')
  assert.equal(removed.name, 'bnep0')
  assert.equal(peer.channel.closed(), true)
  const after = await bus.invoke({
    path: DEVICE_PATH, interface: NETWORK_IFACE, member: 'Disconnect',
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

const create_fake_mgmt = () => {
  const info = new Uint8Array(280)
  info.set(parse_bdaddr(ADAPTER), 0)
  const view = new DataView(info.buffer)
  info[6] = 0x0b
  view.setUint16(7, 0x000f, true)
  view.setUint32(9, 0x000fffff, true)
  view.setUint32(13, SETTINGS.POWERED | SETTINGS.CONNECTABLE | SETTINGS.BONDABLE, true)
  info.set(new TextEncoder().encode('dominux'), 20)
  const reply = (opcode, index, data = new Uint8Array(0)) =>
    ({ event: MGMT_EV.CMD_COMPLETE, index, opcode, status: 0, error: null, data })
  return {
    start: () => true,
    close: () => {},
    tick: () => {},
    async request(frame) {
      const header = decode_header(frame)
      if (header.opcode === MGMT_OP.READ_VERSION) return reply(header.opcode, header.index, Uint8Array.of(0x0b, 0, 0))
      if (header.opcode === MGMT_OP.READ_COMMANDS) return reply(header.opcode, header.index, new Uint8Array(8))
      if (header.opcode === MGMT_OP.READ_INDEX_LIST) return reply(header.opcode, header.index, Uint8Array.of(1, 0, 0, 0))
      if (header.opcode === MGMT_OP.READ_INFO) return reply(header.opcode, header.index, info)
      return reply(header.opcode, header.index)
    },
  }
}

const pan_eir = () => {
  const ad = (type, ...data) => [data.length + 1, type, ...data]
  const name = ad(0x09, ...new TextEncoder().encode('Phone'))
  const uuid = ad(0x03, 0x15, 0x11, 0x16, 0x11)
  return Uint8Array.from([...name, ...uuid])
}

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
    event: MGMT_EV.DEVICE_FOUND, index: 0, address: ADDRESS, address_type: 0, rssi: -50, flags: 0,
    eir: pan_eir(),
  })
  await service.tick()
  const managed = await bus.invoke({ path: '/', interface: OBJECT_MANAGER, member: 'GetManagedObjects' })
  const objects = managed.reply.body[0]
  assert.ok(objects.get(ADAPTER_PATH).has(ADAPTER_IFACE))
  assert.ok(objects.get(ADAPTER_PATH).has(NETWORK_SERVER_IFACE))
  assert.ok(objects.get(DEVICE_PATH).has(NETWORK_IFACE))
  const uuid = await bus.invoke({
    path: DEVICE_PATH, interface: PROPERTIES, member: 'Get', signature: 'ss',
    body: [NETWORK_IFACE, 'UUID'],
  })
  assert.deepEqual(uuid.reply.body[0], v('s', ''))
  await service.stop()
})
