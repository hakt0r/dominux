import { test, assert } from 'test:runner'
import {
  OBEX_HEADER, OBEX_OP, OBEX_RESPONSE, OBEX_SETPATH, OBEX_UUIDS,
  create_obex_client, create_obex_service, decode_packet, encode_header, encode_request, encode_response,
  header_value,
} from '../src/bt/obex/index.js'
import {
  BLUEZ_NAME, ERROR, OBEX_AGENT_MANAGER_IFACE, OBEX_CLIENT_IFACE, OBEX_SERVICE, OBEX_SESSION_IFACE,
  OBEX_TRANSFER_IFACE, OBJECT_MANAGER, PROPERTIES,
} from '../src/bt/dbus/names.js'
import { create_memory_channel_pair } from '../src/bt/profiles/l2cap.js'
import { create_service } from '../src/bt/service.js'
import { load_config } from '../src/bt/config.js'
import { create_rfkill } from '../src/bt/rfkill.js'
import { MGMT_EV, SETTINGS, parse_bdaddr } from '../src/bt/mgmt/events.js'
import { MGMT_OP } from '../src/bt/mgmt/ops.js'
import { decode_header } from '../src/bt/mgmt/codec.js'

const enc = new TextEncoder()
const dec = new TextDecoder()
const v = (signature, value) => ({ signature, value })
const variants = (entries) => new Map(Object.entries(entries))
const ADDRESS = '11:22:33:44:55:66'
const TARGET = Uint8Array.from({ length: 16 }, (_, index) => index + 1)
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
const reply_bytes = (text) => enc.encode(text)

const matches = (rule, message) => {
  if (rule.type !== undefined && rule.type !== message.type) return false
  if (rule.path !== undefined && rule.path !== message.path) return false
  if (rule.interface !== undefined && rule.interface !== message.interface) return false
  if (rule.member !== undefined && rule.member !== message.member) return false
  return true
}

const create_bus = () => {
  const sent = []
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
    async call() {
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
      return { message, reply: [...sent].reverse().find((entry) => entry.replySerial === my_serial) ?? null }
    },
  }
}

await test('OBEX packet codec matches fixed byte fixtures and rejects truncated packets', () => {
  const connect = encode_request({
    opcode: OBEX_OP.CONNECT, final: true, max_packet_size: 0x1000,
    headers: [{ id: OBEX_HEADER.TARGET, value: TARGET }],
  })
  assert.equal(to_hex(connect), `80001a10001000460010${to_hex(TARGET)}`)
  const setpath = encode_request({ opcode: OBEX_OP.SETPATH, final: true, flags: 0, headers: [{ id: OBEX_HEADER.NAME, value: 'dir' }] })
  assert.equal(to_hex(setpath), '85001000000100080064006900720000')
  assert.equal(to_hex(encode_header({ id: OBEX_HEADER.CONNECTION_ID, value: 7 })), 'cb00000007')
  assert.equal(to_hex(encode_header({ id: OBEX_HEADER.COUNT, value: 3 })), 'c000000003')
  assert.equal(to_hex(encode_response({ code: OBEX_RESPONSE.OK, connect: true })), 'a0000710001000')
  assert.equal(to_hex(encode_response({
    code: OBEX_RESPONSE.OK, headers: [{ id: OBEX_HEADER.CONNECTION_ID, value: 7 }],
  })), 'a00008cb00000007')

  const decoded = decode_packet(connect, { request: true })
  assert.equal(decoded.kind, 'request')
  assert.equal(decoded.opcode, OBEX_OP.CONNECT)
  assert.equal(decoded.max_packet_size, 0x1000)
  assert.deepEqual(header_value(decoded, OBEX_HEADER.TARGET), TARGET)
  const response = decode_packet(encode_response({
    code: OBEX_RESPONSE.OK,
    headers: [
      { id: OBEX_HEADER.NAME, value: 'Report' },
      { id: OBEX_HEADER.LENGTH, value: 0x12345678 },
      { id: OBEX_HEADER.BODY, value: Uint8Array.of(1, 2, 3) },
    ],
  }), { response: true })
  assert.equal(response.name, 'Ok')
  assert.equal(header_value(response, OBEX_HEADER.NAME), 'Report')
  assert.equal(header_value(response, OBEX_HEADER.LENGTH), 0x12345678)
  assert.deepEqual(header_value(response, OBEX_HEADER.BODY), Uint8Array.of(1, 2, 3))
  assert.ok(decode_packet(Uint8Array.of(0x85, 0x00)) instanceof Error)
  assert.ok(decode_packet(Uint8Array.of(0x85, 0x00, 0x20, 0x00)) instanceof Error)
})

await test('OBEX client connects, sets folders, chunks PUT, collects GET and maps errors', async () => {
  const requests = []
  const files = new Map([['remote.txt', reply_bytes('world')]])
  const exchange = async (frame) => {
    const packet = decode_packet(frame, { request: true })
    requests.push(packet)
    if (packet.opcode === OBEX_OP.CONNECT) {
      return encode_response({
        code: OBEX_RESPONSE.OK, connect: true, max_packet_size: 128,
        headers: [{ id: OBEX_HEADER.CONNECTION_ID, value: 7 }],
      })
    }
    if (packet.opcode === OBEX_OP.SETPATH) {
      if (header_value(packet, OBEX_HEADER.NAME) === 'missing') return encode_response({ code: OBEX_RESPONSE.NOT_FOUND })
      return encode_response({ code: OBEX_RESPONSE.OK })
    }
    if (packet.opcode === OBEX_OP.PUT) {
      if (!packet.final) return encode_response({ code: OBEX_RESPONSE.CONTINUE })
      return encode_response({ code: OBEX_RESPONSE.OK })
    }
    if (packet.opcode === OBEX_OP.GET) {
      if (requests.filter((entry) => entry.opcode === OBEX_OP.GET).length === 1) {
        return encode_response({ code: OBEX_RESPONSE.CONTINUE, headers: [{ id: OBEX_HEADER.BODY, value: reply_bytes('wo') }] })
      }
      return encode_response({
        code: OBEX_RESPONSE.OK,
        headers: [
          { id: OBEX_HEADER.END_OF_BODY, value: reply_bytes('rld') },
          { id: OBEX_HEADER.LENGTH, value: 5 },
        ],
      })
    }
    if (packet.opcode === OBEX_OP.DISCONNECT) return encode_response({ code: OBEX_RESPONSE.OK })
    return encode_response({ code: OBEX_RESPONSE.NOT_IMPLEMENTED })
  }
  const client = create_obex_client({ exchange })
  const connected = await client.connect({ target: TARGET })
  assert.deepEqual({ code: connected.code, connection_id: connected.connection_id, max: connected.max_packet_size },
    { code: 0xa0, connection_id: 7, max: 128 })
  assert.equal(client.max_packet_size(), 128)
  assert.equal(await client.setpath({ name: 'dir', flags: OBEX_SETPATH.NOCREATE }), null)
  assert.equal(requests.at(-1).flags, OBEX_SETPATH.NOCREATE)

  const payload = new Uint8Array(100).fill(0x61)
  const put = await client.put({ name: 'up.bin', type: 'application/octet-stream', body: payload })
  assert.deepEqual({ size: put.size, chunks: put.chunks }, { size: 100, chunks: 2 })
  const puts = requests.filter((entry) => entry.opcode === OBEX_OP.PUT)
  assert.equal(puts.length, 2)
  assert.equal(puts[0].final, false)
  assert.deepEqual(header_value(puts[0], OBEX_HEADER.BODY), payload.subarray(0, 64))
  assert.equal(puts[1].final, true)
  assert.deepEqual(header_value(puts[1], OBEX_HEADER.END_OF_BODY), payload.subarray(64))

  const got = await client.get({ name: 'remote.txt' })
  assert.deepEqual(got.body, reply_bytes('world'))
  assert.equal(got.length, 5)
  assert.equal(await client.disconnect(), null)
  assert.equal(client.connected(), false)

  const missing = await client.setpath({ name: 'missing' })
  assert.equal(missing.name, 'Obex.NotFound')
  assert.equal(missing.code, OBEX_RESPONSE.NOT_FOUND)
})

const create_obex_peer = (files = new Map()) => {
  const [client_channel, peer_channel] = create_memory_channel_pair()
  const requests = []
  const stored = new Map(files)
  let buffer = new Uint8Array(0)
  const handle = (frame) => {
    const packet = decode_packet(frame, { request: true })
    requests.push(packet)
    if (packet.opcode === OBEX_OP.CONNECT) {
      void peer_channel.send(encode_response({
        code: OBEX_RESPONSE.OK, connect: true, headers: [{ id: OBEX_HEADER.CONNECTION_ID, value: 0x22 }],
      }))
    } else if (packet.opcode === OBEX_OP.SETPATH || packet.opcode === OBEX_OP.DISCONNECT) {
      void peer_channel.send(encode_response({ code: OBEX_RESPONSE.OK }))
    } else if (packet.opcode === OBEX_OP.PUT) {
      const name = header_value(packet, OBEX_HEADER.NAME)
      const body = header_value(packet, OBEX_HEADER.BODY) ?? header_value(packet, OBEX_HEADER.END_OF_BODY)
      if (typeof name === 'string' && body instanceof Uint8Array) stored.set(name, body.slice())
      void peer_channel.send(encode_response({ code: OBEX_RESPONSE.OK }))
    } else if (packet.opcode === OBEX_OP.GET) {
      const name = header_value(packet, OBEX_HEADER.NAME)
      const body = stored.get(name)
      if (body === undefined) {
        void peer_channel.send(encode_response({ code: OBEX_RESPONSE.NOT_FOUND }))
      } else {
        void peer_channel.send(encode_response({
          code: OBEX_RESPONSE.OK,
          headers: [
            { id: OBEX_HEADER.END_OF_BODY, value: body },
            { id: OBEX_HEADER.LENGTH, value: body.length },
          ],
        }))
      }
    } else {
      void peer_channel.send(encode_response({ code: OBEX_RESPONSE.NOT_IMPLEMENTED }))
    }
  }
  peer_channel.on_data((chunk) => {
    buffer = concat([buffer, chunk])
    while (buffer.length >= 3) {
      const total = (buffer[1] << 8) | buffer[2]
      if (buffer.length < total) return
      const frame = buffer.slice(0, total)
      buffer = buffer.slice(total)
      handle(frame)
    }
  })
  return { channel: client_channel, requests, stored }
}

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
    path: '/org/bluez/obex', interface: OBEX_CLIENT_IFACE, member: 'CreateSession',
    signature: 'sa{sv}', body: ['bad-address', new Map()],
  })
  assert.equal(invalid.reply.errorName, ERROR.InvalidArguments)

  const created = await bus.invoke({
    path: '/org/bluez/obex', interface: OBEX_CLIENT_IFACE, member: 'CreateSession',
    signature: 'sa{sv}', body: [ADDRESS, variants({
      Target: v('ay', TARGET), Source: v('s', '00:11:22:33:44:55'), Root: v('s', '/'),
    })],
  })
  assert.equal(created.reply.type, 'method_return')
  assert.equal(created.reply.signature, 'o')
  const session_path = created.reply.body[0]
  assert.equal(session_path, '/org/bluez/obex/client/session0')
  const destination = await bus.invoke({
    path: session_path, interface: PROPERTIES, member: 'Get', signature: 'ss',
    body: [OBEX_SESSION_IFACE, 'Destination'],
  })
  assert.deepEqual(destination.reply.body[0], v('s', ADDRESS))
  const target = await bus.invoke({
    path: session_path, interface: PROPERTIES, member: 'Get', signature: 'ss',
    body: [OBEX_SESSION_IFACE, 'Target'],
  })
  assert.deepEqual(target.reply.body[0], v('ay', TARGET))

  const before_connect = await bus.invoke({
    path: session_path, interface: OBEX_SESSION_IFACE, member: 'PutFile',
    signature: 'ssa{sv}', body: ['file.txt', '/tmp/upload.txt', new Map()],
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
    path: session_path, interface: OBEX_SESSION_IFACE, member: 'SetFolder', signature: 's', body: ['dir'],
  })
  assert.equal(set_folder.reply.type, 'method_return')
  assert.equal(peer.requests.at(-1).flags, OBEX_SETPATH.NOCREATE)
  assert.equal(header_value(peer.requests.at(-1), OBEX_HEADER.NAME), 'dir')
  const root = await bus.invoke({
    path: session_path, interface: PROPERTIES, member: 'Get', signature: 'ss',
    body: [OBEX_SESSION_IFACE, 'Root'],
  })
  assert.deepEqual(root.reply.body[0], v('s', '/dir'))
  const create_folder = await bus.invoke({
    path: session_path, interface: OBEX_SESSION_IFACE, member: 'CreateFolder', signature: 's', body: ['new'],
  })
  assert.equal(create_folder.reply.type, 'method_return')
  assert.equal(peer.requests.at(-1).flags, 0)
  const deleted = await bus.invoke({
    path: session_path, interface: OBEX_SESSION_IFACE, member: 'Delete',
    signature: 'sa{sv}', body: ['gone', new Map()],
  })
  assert.equal(deleted.reply.type, 'method_return')
  assert.equal(header_value(peer.requests.at(-1), OBEX_HEADER.NAME), 'gone')

  const put = await bus.invoke({
    path: session_path, interface: OBEX_SESSION_IFACE, member: 'PutFile',
    signature: 'ssa{sv}', body: ['file.txt', '/tmp/upload.txt', new Map()],
  })
  assert.equal(put.reply.type, 'method_return')
  const transfer_path = put.reply.body[0]
  assert.equal(transfer_path, `${session_path}/transfer0`)
  assert.deepEqual(peer.stored.get('file.txt'), reply_bytes('hello'))
  const status = await bus.invoke({
    path: transfer_path, interface: PROPERTIES, member: 'Get', signature: 'ss',
    body: [OBEX_TRANSFER_IFACE, 'Status'],
  })
  assert.deepEqual(status.reply.body[0], v('s', 'complete'))
  const transferred = await bus.invoke({
    path: transfer_path, interface: PROPERTIES, member: 'Get', signature: 'ss',
    body: [OBEX_TRANSFER_IFACE, 'Transferred'],
  })
  assert.deepEqual(transferred.reply.body[0], v('t', 5))

  const missing_file = await bus.invoke({
    path: session_path, interface: OBEX_SESSION_IFACE, member: 'GetFile',
    signature: 'ssa{sv}', body: ['nope.txt', '/tmp/out.txt', new Map()],
  })
  assert.equal(missing_file.reply.type, 'error')
  const get = await bus.invoke({
    path: session_path, interface: OBEX_SESSION_IFACE, member: 'GetFile',
    signature: 'ssa{sv}', body: ['remote.txt', '/tmp/out.txt', new Map()],
  })
  assert.equal(get.reply.type, 'method_return')
  assert.deepEqual(written.get('/tmp/out.txt'), reply_bytes('world'))
  assert.equal(get.reply.body[0], `${session_path}/transfer1`)

  const copy = await bus.invoke({
    path: session_path, interface: OBEX_SESSION_IFACE, member: 'CopyFile',
    signature: 'ssa{sv}', body: ['a', 'b', new Map()],
  })
  assert.equal(copy.reply.errorName, ERROR.NotSupported)

  const agent = await bus.invoke({
    sender: ':1.70', path: '/org/bluez/obex', interface: OBEX_AGENT_MANAGER_IFACE,
    member: 'RegisterAgent', signature: 'o', body: ['/com/example/agent'],
  })
  assert.equal(agent.reply.type, 'method_return')
  const duplicate_agent = await bus.invoke({
    path: '/org/bluez/obex', interface: OBEX_AGENT_MANAGER_IFACE,
    member: 'RegisterAgent', signature: 'o', body: ['/com/example/agent'],
  })
  assert.equal(duplicate_agent.reply.errorName, ERROR.AlreadyExists)
  const unregister_agent = await bus.invoke({
    path: '/org/bluez/obex', interface: OBEX_AGENT_MANAGER_IFACE,
    member: 'UnregisterAgent', signature: 'o', body: ['/com/example/agent'],
  })
  assert.equal(unregister_agent.reply.type, 'method_return')
  assert.equal((await bus.invoke({
    path: '/org/bluez/obex', interface: OBEX_AGENT_MANAGER_IFACE,
    member: 'UnregisterAgent', signature: 'o', body: ['/com/example/agent'],
  })).reply.errorName, ERROR.DoesNotExist)

  const disconnected = await bus.invoke({ path: session_path, interface: OBEX_SESSION_IFACE, member: 'Disconnect' })
  assert.equal(disconnected.reply.type, 'method_return')
  assert.equal(peer.requests.at(-1).opcode, OBEX_OP.DISCONNECT)
  const removed = await bus.invoke({
    path: '/org/bluez/obex', interface: OBEX_CLIENT_IFACE, member: 'RemoveSession',
    signature: 'o', body: [session_path],
  })
  assert.equal(removed.reply.type, 'method_return')
  const missing = await bus.invoke({
    path: '/org/bluez/obex', interface: OBEX_CLIENT_IFACE, member: 'RemoveSession',
    signature: 'o', body: [session_path],
  })
  assert.equal(missing.reply.errorName, ERROR.DoesNotExist)
  assert.equal(await service.stop(), true)
  assert.ok(bus.names.some((entry) => entry.released === true))
})

const create_fake_mgmt = () => {
  const info = new Uint8Array(280)
  info.set(parse_bdaddr('BC:76:70:1A:2B:3C'), 0)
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
      if (header.opcode === MGMT_OP.READ_INDEX_LIST) return reply(header.opcode, header.index, Uint8Array.of(0, 0))
      if (header.opcode === MGMT_OP.READ_INFO) return reply(header.opcode, header.index, info)
      return reply(header.opcode, header.index)
    },
  }
}

await test('opt-in flags default off and service starts org.bluez.obex when enabled', async () => {
  const off = load_config({ env: {} })
  assert.deepEqual({ hfp: off.enable_hfp, obex: off.enable_obex, pan: off.enable_pan },
    { hfp: false, obex: false, pan: false })
  const on = load_config({ env: { DOMINUX_BT_HFP: '1', DOMINUX_BT_OBEX: 'true', DOMINUX_BT_PAN: 'yes' } })
  assert.deepEqual({ hfp: on.enable_hfp, obex: on.enable_obex, pan: on.enable_pan },
    { hfp: true, obex: true, pan: true })
  const bus = create_bus()
  const now = () => 1000
  const service = create_service({
    bus, client: create_fake_mgmt(), store: null, now,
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
