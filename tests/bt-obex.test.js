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
await test('OBEX packet codec matches fixed byte fixtures and rejects truncated packets', () => {
  const connect = encode_request({
    opcode: OBEX_OP.CONNECT,
    final: true,
    max_packet_size: 0x1000,
    headers: [{ id: OBEX_HEADER.TARGET, value: TARGET }],
  })
  assert.equal(to_hex(connect), `80001a10001000460010${to_hex(TARGET)}`)
  const setpath = encode_request({
    opcode: OBEX_OP.SETPATH,
    final: true,
    flags: 0,
    headers: [{ id: OBEX_HEADER.NAME, value: 'dir' }],
  })
  assert.equal(to_hex(setpath), '85001000000100080064006900720000')
  assert.equal(to_hex(encode_header({ id: OBEX_HEADER.CONNECTION_ID, value: 7 })), 'cb00000007')
  assert.equal(to_hex(encode_header({ id: OBEX_HEADER.COUNT, value: 3 })), 'c000000003')
  assert.equal(to_hex(encode_response({ code: OBEX_RESPONSE.OK, connect: true })), 'a0000710001000')
  assert.equal(
    to_hex(encode_response({
      code: OBEX_RESPONSE.OK,
      headers: [{ id: OBEX_HEADER.CONNECTION_ID, value: 7 }],
    })),
    'a00008cb00000007',
  )

  const decoded = decode_packet(connect, { request: true })
  assert.equal(decoded.kind, 'request')
  assert.equal(decoded.opcode, OBEX_OP.CONNECT)
  assert.equal(decoded.max_packet_size, 0x1000)
  assert.deepEqual(header_value(decoded, OBEX_HEADER.TARGET), TARGET)
  const response = decode_packet(
    encode_response({
      code: OBEX_RESPONSE.OK,
      headers: [
        { id: OBEX_HEADER.NAME, value: 'Report' },
        { id: OBEX_HEADER.LENGTH, value: 0x12345678 },
        { id: OBEX_HEADER.BODY, value: Uint8Array.of(1, 2, 3) },
      ],
    }),
    { response: true },
  )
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
        code: OBEX_RESPONSE.OK,
        connect: true,
        max_packet_size: 128,
        headers: [{ id: OBEX_HEADER.CONNECTION_ID, value: 7 }],
      })
    }
    if (packet.opcode === OBEX_OP.SETPATH) {
      if (header_value(packet, OBEX_HEADER.NAME) === 'missing') {
        return encode_response({ code: OBEX_RESPONSE.NOT_FOUND })
      }
      return encode_response({ code: OBEX_RESPONSE.OK })
    }
    if (packet.opcode === OBEX_OP.PUT) {
      if (!packet.final) return encode_response({ code: OBEX_RESPONSE.CONTINUE })
      return encode_response({ code: OBEX_RESPONSE.OK })
    }
    if (packet.opcode === OBEX_OP.GET) {
      if (requests.filter((entry) => entry.opcode === OBEX_OP.GET).length === 1) {
        return encode_response({
          code: OBEX_RESPONSE.CONTINUE,
          headers: [{ id: OBEX_HEADER.BODY, value: reply_bytes('wo') }],
        })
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
  assert.deepEqual({ code: connected.code, connection_id: connected.connection_id, max: connected.max_packet_size }, {
    code: 0xa0,
    connection_id: 7,
    max: 128,
  })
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
