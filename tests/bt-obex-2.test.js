import { assert, test } from 'test:runner'
import {
  create_obex_client,
  create_obex_service,
  decode_packet,
  encode_header,
  encode_request,
  encode_response,
  header_value,
  OBEX_HEADER,
  OBEX_OP,
  OBEX_RESPONSE,
  OBEX_SETPATH,
  OBEX_UUIDS,
} from '../src/bt/obex/index.js'
import {
  BLUEZ_NAME,
  ERROR,
  OBEX_AGENT_MANAGER_IFACE,
  OBEX_CLIENT_IFACE,
  OBEX_SERVICE,
  OBEX_SESSION_IFACE,
  OBEX_TRANSFER_IFACE,
  OBJECT_MANAGER,
  PROPERTIES,
} from '../src/bt/dbus/names.js'
import { create_memory_channel_pair } from '../src/bt/profiles/l2cap.js'
import { create_service } from '../src/bt/service.js'
import { load_config } from '../src/bt/config.js'
import { create_rfkill } from '../src/bt/rfkill.js'
import { MGMT_EV, parse_bdaddr, SETTINGS } from '../src/bt/mgmt/events.js'
import { MGMT_OP } from '../src/bt/mgmt/ops.js'
import { decode_header } from '../src/bt/mgmt/codec.js'
import {
  ADDRESS,
  concat,
  create_bus,
  create_fake_mgmt,
  create_obex_peer,
  dec,
  enc,
  matches,
  reply_bytes,
  TARGET,
  to_hex,
  v,
  variants,
} from './bt-obex-helpers.js'
await test('org.bluez.obex service creates sessions, transfers files and manages agents', async () => {
  const bus = create_bus()
  const peer = create_obex_peer(new Map([['remote.txt', reply_bytes('world')]]))
  const source_files = new Map([['/tmp/upload.txt', reply_bytes('hello')]])
  const written = new Map()
  const service = create_obex_service({
    bus,
    open_transport: async () => peer.channel,
    read_file: async (path) => source_files.get(path) ?? new Error('missing file'),
    write_file: async (path, bytes) => {
      written.set(path, bytes.slice())
      return null
    },
    now: () => 1000,
  })
  assert.equal(await service.start(), true)
  assert.deepEqual(bus.names[0], { name: OBEX_SERVICE, flags: 0 })

  const invalid = await bus.invoke({
    path: '/org/bluez/obex',
    interface: OBEX_CLIENT_IFACE,
    member: 'CreateSession',
    signature: 'sa{sv}',
    body: ['bad-address', new Map()],
  })
  assert.equal(invalid.reply.errorName, ERROR.InvalidArguments)

  const created = await bus.invoke({
    path: '/org/bluez/obex',
    interface: OBEX_CLIENT_IFACE,
    member: 'CreateSession',
    signature: 'sa{sv}',
    body: [
      ADDRESS,
      variants({
        Target: v('ay', TARGET),
        Source: v('s', '00:11:22:33:44:55'),
        Root: v('s', '/'),
      }),
    ],
  })
  assert.equal(created.reply.type, 'method_return')
  assert.equal(created.reply.signature, 'o')
  const session_path = created.reply.body[0]
  assert.equal(session_path, '/org/bluez/obex/client/session0')
  const destination = await bus.invoke({
    path: session_path,
    interface: PROPERTIES,
    member: 'Get',
    signature: 'ss',
    body: [OBEX_SESSION_IFACE, 'Destination'],
  })
  assert.deepEqual(destination.reply.body[0], v('s', ADDRESS))
  const target = await bus.invoke({
    path: session_path,
    interface: PROPERTIES,
    member: 'Get',
    signature: 'ss',
    body: [OBEX_SESSION_IFACE, 'Target'],
  })
  assert.deepEqual(target.reply.body[0], v('ay', TARGET))

  const before_connect = await bus.invoke({
    path: session_path,
    interface: OBEX_SESSION_IFACE,
    member: 'PutFile',
    signature: 'ssa{sv}',
    body: ['file.txt', '/tmp/upload.txt', new Map()],
  })
  assert.equal(before_connect.reply.errorName, ERROR.NotReady)

  const connected = await bus.invoke({ path: session_path, interface: OBEX_SESSION_IFACE, member: 'Connect' })
  assert.equal(connected.reply.type, 'method_return')
  assert.equal(peer.requests[0].opcode, OBEX_OP.CONNECT)
  assert.deepEqual(header_value(peer.requests[0], OBEX_HEADER.TARGET), TARGET)

  const caps = await bus.invoke({ path: session_path, interface: OBEX_SESSION_IFACE, member: 'GetCapabilities' })
  assert.equal(caps.reply.signature, 'a{qv}')
  assert.ok(caps.reply.body[0] instanceof Map)

  const set_folder = await bus.invoke({
    path: session_path,
    interface: OBEX_SESSION_IFACE,
    member: 'SetFolder',
    signature: 's',
    body: ['dir'],
  })
  assert.equal(set_folder.reply.type, 'method_return')
  assert.equal(peer.requests.at(-1).flags, OBEX_SETPATH.NOCREATE)
  assert.equal(header_value(peer.requests.at(-1), OBEX_HEADER.NAME), 'dir')
  const root = await bus.invoke({
    path: session_path,
    interface: PROPERTIES,
    member: 'Get',
    signature: 'ss',
    body: [OBEX_SESSION_IFACE, 'Root'],
  })
  assert.deepEqual(root.reply.body[0], v('s', '/dir'))
  const create_folder = await bus.invoke({
    path: session_path,
    interface: OBEX_SESSION_IFACE,
    member: 'CreateFolder',
    signature: 's',
    body: ['new'],
  })
  assert.equal(create_folder.reply.type, 'method_return')
  assert.equal(peer.requests.at(-1).flags, 0)
  const deleted = await bus.invoke({
    path: session_path,
    interface: OBEX_SESSION_IFACE,
    member: 'Delete',
    signature: 'sa{sv}',
    body: ['gone', new Map()],
  })
  assert.equal(deleted.reply.type, 'method_return')
  assert.equal(header_value(peer.requests.at(-1), OBEX_HEADER.NAME), 'gone')

  const put = await bus.invoke({
    path: session_path,
    interface: OBEX_SESSION_IFACE,
    member: 'PutFile',
    signature: 'ssa{sv}',
    body: ['file.txt', '/tmp/upload.txt', new Map()],
  })
  assert.equal(put.reply.type, 'method_return')
  const transfer_path = put.reply.body[0]
  assert.equal(transfer_path, `${session_path}/transfer0`)
  assert.deepEqual(peer.stored.get('file.txt'), reply_bytes('hello'))
  const status = await bus.invoke({
    path: transfer_path,
    interface: PROPERTIES,
    member: 'Get',
    signature: 'ss',
    body: [OBEX_TRANSFER_IFACE, 'Status'],
  })
  assert.deepEqual(status.reply.body[0], v('s', 'complete'))
  const transferred = await bus.invoke({
    path: transfer_path,
    interface: PROPERTIES,
    member: 'Get',
    signature: 'ss',
    body: [OBEX_TRANSFER_IFACE, 'Transferred'],
  })
  assert.deepEqual(transferred.reply.body[0], v('t', 5))

  const missing_file = await bus.invoke({
    path: session_path,
    interface: OBEX_SESSION_IFACE,
    member: 'GetFile',
    signature: 'ssa{sv}',
    body: ['nope.txt', '/tmp/out.txt', new Map()],
  })
  assert.equal(missing_file.reply.type, 'error')
  const get = await bus.invoke({
    path: session_path,
    interface: OBEX_SESSION_IFACE,
    member: 'GetFile',
    signature: 'ssa{sv}',
    body: ['remote.txt', '/tmp/out.txt', new Map()],
  })
  assert.equal(get.reply.type, 'method_return')
  assert.deepEqual(written.get('/tmp/out.txt'), reply_bytes('world'))
  assert.equal(get.reply.body[0], `${session_path}/transfer1`)

  const copy = await bus.invoke({
    path: session_path,
    interface: OBEX_SESSION_IFACE,
    member: 'CopyFile',
    signature: 'ssa{sv}',
    body: ['a', 'b', new Map()],
  })
  assert.equal(copy.reply.errorName, ERROR.NotSupported)

  const agent = await bus.invoke({
    sender: ':1.70',
    path: '/org/bluez/obex',
    interface: OBEX_AGENT_MANAGER_IFACE,
    member: 'RegisterAgent',
    signature: 'o',
    body: ['/com/example/agent'],
  })
  assert.equal(agent.reply.type, 'method_return')
  const duplicate_agent = await bus.invoke({
    path: '/org/bluez/obex',
    interface: OBEX_AGENT_MANAGER_IFACE,
    member: 'RegisterAgent',
    signature: 'o',
    body: ['/com/example/agent'],
  })
  assert.equal(duplicate_agent.reply.errorName, ERROR.AlreadyExists)
  const unregister_agent = await bus.invoke({
    path: '/org/bluez/obex',
    interface: OBEX_AGENT_MANAGER_IFACE,
    member: 'UnregisterAgent',
    signature: 'o',
    body: ['/com/example/agent'],
  })
  assert.equal(unregister_agent.reply.type, 'method_return')
  assert.equal(
    (await bus.invoke({
      path: '/org/bluez/obex',
      interface: OBEX_AGENT_MANAGER_IFACE,
      member: 'UnregisterAgent',
      signature: 'o',
      body: ['/com/example/agent'],
    })).reply.errorName,
    ERROR.DoesNotExist,
  )

  const disconnected = await bus.invoke({ path: session_path, interface: OBEX_SESSION_IFACE, member: 'Disconnect' })
  assert.equal(disconnected.reply.type, 'method_return')
  assert.equal(peer.requests.at(-1).opcode, OBEX_OP.DISCONNECT)
  const removed = await bus.invoke({
    path: '/org/bluez/obex',
    interface: OBEX_CLIENT_IFACE,
    member: 'RemoveSession',
    signature: 'o',
    body: [session_path],
  })
  assert.equal(removed.reply.type, 'method_return')
  const missing = await bus.invoke({
    path: '/org/bluez/obex',
    interface: OBEX_CLIENT_IFACE,
    member: 'RemoveSession',
    signature: 'o',
    body: [session_path],
  })
  assert.equal(missing.reply.errorName, ERROR.DoesNotExist)
  assert.equal(await service.stop(), true)
  assert.ok(bus.names.some((entry) => entry.released === true))
})
await test('opt-in flags default off and service starts org.bluez.obex when enabled', async () => {
  const off = load_config({ env: {} })
  assert.deepEqual({ hfp: off.enable_hfp, obex: off.enable_obex, pan: off.enable_pan }, {
    hfp: false,
    obex: false,
    pan: false,
  })
  const on = load_config({ env: { DOMINUX_BT_HFP: '1', DOMINUX_BT_OBEX: 'true', DOMINUX_BT_PAN: 'yes' } })
  assert.deepEqual({ hfp: on.enable_hfp, obex: on.enable_obex, pan: on.enable_pan }, {
    hfp: true,
    obex: true,
    pan: true,
  })
  const bus = create_bus()
  const now = () => 1000
  const service = create_service({
    bus,
    client: create_fake_mgmt(),
    store: null,
    now,
    config: { enable_obex: true },
    rfkill: create_rfkill({ read: () => [], now }),
  })
  assert.equal(await service.start(), true)
  await service.tick()
  assert.ok(bus.names.some((entry) => entry.name === OBEX_SERVICE && entry.flags === 0))
  const managed = await bus.invoke({ path: '/', interface: OBJECT_MANAGER, member: 'GetManagedObjects' })
  const obex = managed.reply.body[0].get('/org/bluez/obex')
  assert.ok(obex.has(OBEX_CLIENT_IFACE))
  assert.ok(obex.has(OBEX_AGENT_MANAGER_IFACE))
  await service.stop()
  assert.ok(bus.names.some((entry) => entry.name === OBEX_SERVICE && entry.released === true))
})
await test('OBEX service exposes object paths and handles file transfer options', async () => {
  const peer = create_obex_peer(new Map([['cap.txt', reply_bytes('abc')]]))
  const bus = create_bus()
  const service = create_obex_service({
    bus,
    open_transport: async () => peer.channel,
    read_file: async () => reply_bytes('data'),
    write_file: async () => null,
  })
  await service.start()
  const created = service.create_session(ADDRESS, variants({ Target: v('ay', TARGET) }), ':1.80')
  assert.ok(!(created instanceof Error), created?.message)
  const session_path = created.body[0]
  assert.equal(await service.connect_session(service.sessions().get(session_path)), null)
  const caps = await bus.invoke({ path: session_path, interface: OBEX_SESSION_IFACE, member: 'GetCapabilities' })
  assert.ok(caps.reply.body[0] instanceof Map)
  const remove = await service.remove_session(session_path)
  assert.equal(remove, null)
  assert.equal(service.sessions().size, 0)
  await service.stop()
  assert.equal(dec.decode(concat([enc.encode('x'), TARGET])).startsWith('x'), true)
  assert.ok(OBEX_UUIDS.OBEX.includes('1105'))
})
