import { assert, test } from 'test:runner'
import { DXBT } from '../src/backend/bt.js'
import {
  ATT_ERROR,
  ATT_MTU_MAX,
  ATT_MTU_MIN,
  ATT_OP,
  create_att_transport,
  decode_pdu,
  encode_error_response,
  encode_exchange_mtu_request,
  encode_exchange_mtu_response,
  encode_execute_write_request,
  encode_execute_write_response,
  encode_find_by_type_value_request,
  encode_find_by_type_value_response,
  encode_find_information_request,
  encode_find_information_response,
  encode_handle_value_confirmation,
  encode_handle_value_indication,
  encode_handle_value_notification,
  encode_prepare_write_request,
  encode_prepare_write_response,
  encode_read_blob_request,
  encode_read_blob_response,
  encode_read_by_group_type_request,
  encode_read_by_group_type_response,
  encode_read_by_type_request,
  encode_read_by_type_response,
  encode_read_multiple_request,
  encode_read_multiple_response,
  encode_read_request,
  encode_read_response,
  encode_signed_write_command,
  encode_write_command,
  encode_write_request,
  encode_write_response,
  uuid16_full,
} from '../src/bt/profiles/att/index.js'

const bytes = (...values) => Uint8Array.from(values)
const hex = (value) => [...value].map((byte) => byte.toString(16).padStart(2, '0')).join('')
const signature = Uint8Array.from({ length: 12 }, (_, index) => index + 1)
const long_uuid = '00112233-4455-6677-8899-aabbccddeeff'

await test('ATT golden bytes cover requests, responses, commands and handle values', () => {
  const cases = [
    [encode_error_response(0x0a, 3, ATT_ERROR.INVALID_HANDLE), bytes(0x01, 0x0a, 0x03, 0x00, 0x01)],
    [encode_exchange_mtu_request(247), bytes(0x02, 0xf7, 0x00)],
    [encode_exchange_mtu_response(256), bytes(0x03, 0x00, 0x01)],
    [encode_find_information_request(1, 0xffff), bytes(0x04, 0x01, 0x00, 0xff, 0xff)],
    [encode_find_information_response([{ handle: 1, uuid: 0x2800 }]), bytes(0x05, 0x01, 0x01, 0x00, 0x00, 0x28)],
    [
      encode_find_by_type_value_request(1, 5, 0x2803, bytes(0x12, 0x34)),
      bytes(0x06, 0x01, 0x00, 0x05, 0x00, 0x03, 0x28, 0x12, 0x34),
    ],
    [encode_find_by_type_value_response([1, 4]), bytes(0x07, 0x01, 0x00, 0x04, 0x00)],
    [encode_read_by_type_request(1, 0xffff, 0x2803), bytes(0x08, 0x01, 0x00, 0xff, 0xff, 0x03, 0x28)],
    [
      encode_read_by_type_response(5, [{ handle: 2, value: bytes(0x20, 0x03, 0x00) }]),
      bytes(0x09, 0x05, 0x02, 0x00, 0x20, 0x03, 0x00),
    ],
    [encode_read_request(0x10), bytes(0x0a, 0x10, 0x00)],
    [encode_read_response(bytes(0x41, 0x42)), bytes(0x0b, 0x41, 0x42)],
    [encode_read_blob_request(0x10, 0x20), bytes(0x0c, 0x10, 0x00, 0x20, 0x00)],
    [encode_read_blob_response(bytes(0xaa)), bytes(0x0d, 0xaa)],
    [encode_read_multiple_request([2, 4]), bytes(0x0e, 0x02, 0x00, 0x04, 0x00)],
    [encode_read_multiple_response(bytes(0x01, 0x02)), bytes(0x0f, 0x01, 0x02)],
    [encode_read_by_group_type_request(1, 0xffff, 0x2800), bytes(0x10, 0x01, 0x00, 0xff, 0xff, 0x00, 0x28)],
    [
      encode_read_by_group_type_response(8, [{ handle: 1, value: bytes(1, 0, 5, 0, 0, 0x28) }]),
      bytes(0x11, 8, 1, 0, 1, 0, 5, 0, 0, 0x28),
    ],
    [encode_write_request(0x10, bytes(1, 2)), bytes(0x12, 0x10, 0x00, 1, 2)],
    [encode_write_response(), bytes(0x13)],
    [encode_prepare_write_request(0x10, 4, bytes(0xaa)), bytes(0x16, 0x10, 0x00, 0x04, 0x00, 0xaa)],
    [encode_prepare_write_response(0x10, 4, bytes(0xaa)), bytes(0x17, 0x10, 0x00, 0x04, 0x00, 0xaa)],
    [encode_execute_write_request(1), bytes(0x18, 0x01)],
    [encode_execute_write_response(), bytes(0x19)],
    [encode_write_command(0x10, bytes(3)), bytes(0x52, 0x10, 0x00, 3)],
    [encode_signed_write_command(0x10, bytes(3), signature), bytes(0xd2, 0x10, 0x00, 3, ...signature)],
    [encode_handle_value_notification(0x10, bytes(9)), bytes(0x1b, 0x10, 0x00, 9)],
    [encode_handle_value_indication(0x10, bytes(9)), bytes(0x1d, 0x10, 0x00, 9)],
    [encode_handle_value_confirmation(), bytes(0x1e)],
  ]
  for (const [encoded, expected] of cases) {
    assert.ok(!(encoded instanceof Error), encoded?.message)
    assert.equal(hex(encoded), hex(expected))
  }
})

await test('ATT decode parses every PDU shape and preserves values', () => {
  const error = decode_pdu(bytes(0x01, 0x0a, 0x03, 0x00, 0x01))
  assert.deepEqual(
    {
      op: error.op,
      request_op: error.request_op,
      handle: error.handle,
      error: error.error,
      error_name: error.error_name,
    },
    { op: ATT_OP.ERROR_RESPONSE, request_op: 0x0a, handle: 3, error: 1, error_name: 'InvalidHandle' },
  )
  assert.equal(decode_pdu(bytes(0x02, 0xf7, 0x00)).mtu, 247)
  assert.equal(decode_pdu(bytes(0x03, 0x00, 0x01)).mtu, 256)
  const find_info = decode_pdu(bytes(0x05, 0x01, 0x01, 0x00, 0x00, 0x28))
  assert.equal(find_info.entries[0].handle, 1)
  assert.equal(find_info.entries[0].uuid, uuid16_full(0x2800))
  const wide = decode_pdu(encode_find_information_response([{ handle: 2, uuid: long_uuid }]))
  assert.equal(wide.format, 0x02)
  assert.equal(wide.entries[0].uuid, long_uuid)
  assert.deepEqual(decode_pdu(bytes(0x06, 1, 0, 5, 0, 3, 0x28, 0x12, 0x34)), {
    op: ATT_OP.FIND_BY_TYPE_VALUE_REQUEST,
    start_handle: 1,
    end_handle: 5,
    uuid: uuid16_full(0x2803),
    value: bytes(0x12, 0x34),
    raw: bytes(0x06, 1, 0, 5, 0, 3, 0x28, 0x12, 0x34),
  })
  assert.deepEqual(decode_pdu(bytes(0x07, 1, 0, 4, 0)).handles, [1, 4])
  const rbt = decode_pdu(bytes(0x08, 1, 0, 0xff, 0xff, 3, 0x28))
  assert.equal(rbt.start_handle, 1)
  assert.deepEqual(rbt.uuids, [uuid16_full(0x2803)])
  const rbt_rsp = decode_pdu(bytes(0x09, 5, 2, 0, 0x20, 3, 0))
  assert.equal(rbt_rsp.length, 5)
  assert.deepEqual(rbt_rsp.entries[0].value, bytes(0x20, 3, 0))
  assert.equal(decode_pdu(bytes(0x0a, 0x10, 0)).handle, 0x10)
  assert.deepEqual(decode_pdu(bytes(0x0b, 0x41, 0x42)).value, bytes(0x41, 0x42))
  assert.deepEqual(decode_pdu(bytes(0x0c, 0x10, 0, 0x20, 0)), {
    op: ATT_OP.READ_BLOB_REQUEST,
    handle: 0x10,
    offset: 0x20,
    raw: bytes(0x0c, 0x10, 0, 0x20, 0),
  })
  assert.deepEqual(decode_pdu(bytes(0x0e, 2, 0, 4, 0)).handles, [2, 4])
  assert.equal(decode_pdu(bytes(0x10, 1, 0, 0xff, 0xff, 0, 0x28)).uuid, uuid16_full(0x2800))
  assert.equal(decode_pdu(bytes(0x11, 8, 1, 0, 1, 0, 5, 0, 0, 0x28)).entries[0].handle, 1)
  assert.deepEqual(decode_pdu(bytes(0x12, 0x10, 0, 1, 2)), {
    op: ATT_OP.WRITE_REQUEST,
    handle: 0x10,
    value: bytes(1, 2),
    raw: bytes(0x12, 0x10, 0, 1, 2),
  })
  assert.equal(decode_pdu(bytes(0x13)).op, ATT_OP.WRITE_RESPONSE)
  assert.deepEqual(decode_pdu(bytes(0x16, 0x10, 0, 4, 0, 0xaa)), {
    op: ATT_OP.PREPARE_WRITE_REQUEST,
    handle: 0x10,
    offset: 4,
    value: bytes(0xaa),
    raw: bytes(0x16, 0x10, 0, 4, 0, 0xaa),
  })
  assert.equal(decode_pdu(bytes(0x17, 0x10, 0, 4, 0, 0xaa)).offset, 4)
  assert.equal(decode_pdu(bytes(0x18, 0)).flags, 0)
  assert.equal(decode_pdu(bytes(0x19)).op, ATT_OP.EXECUTE_WRITE_RESPONSE)
  assert.deepEqual(decode_pdu(bytes(0x52, 0x10, 0, 3)).value, bytes(3))
  const signed = decode_pdu(bytes(0xd2, 0x10, 0, 3, ...signature))
  assert.deepEqual(signed.value, bytes(3))
  assert.deepEqual(signed.signature, signature)
  const notification = decode_pdu(bytes(0x1b, 0x10, 0, 9))
  assert.equal(notification.handle, 0x10)
  assert.deepEqual(notification.value, bytes(9))
  assert.equal(decode_pdu(bytes(0x1d, 0x10, 0, 9)).op, ATT_OP.HANDLE_VALUE_INDICATION)
  assert.equal(decode_pdu(bytes(0x1e)).op, ATT_OP.HANDLE_VALUE_CONFIRMATION)
})

await test('ATT codec returns errors for bad ranges, lengths, opcodes and UUIDs', () => {
  const bad_encodes = [
    encode_error_response(0x100, 0, 1),
    encode_error_response(1, 0, 0x100),
    encode_exchange_mtu_request(ATT_MTU_MIN - 1),
    encode_exchange_mtu_request(ATT_MTU_MAX + 1),
    encode_exchange_mtu_response(22),
    encode_find_information_request(1, 0x10000),
    encode_find_information_response([{ handle: 1, uuid: 'not-a-uuid' }]),
    encode_write_request(0x10000, bytes(1)),
    encode_signed_write_command(1, bytes(1), bytes(1, 2)),
    encode_prepare_write_request(1, -1, bytes(1)),
    encode_execute_write_request(2),
    encode_read_by_type_request(1, 0xffff, []),
  ]
  for (const result of bad_encodes) assert.ok(result instanceof Error)
  const truncated = decode_pdu(bytes(0x01, 0x0a))
  assert.ok(truncated instanceof Error)
  assert.equal(truncated.incomplete, true)
  assert.equal(decode_pdu(null) instanceof Error, true)
  assert.equal(decode_pdu(new Uint8Array(0)).incomplete, true)
  assert.ok(decode_pdu(bytes(0x55, 0)) instanceof Error)
  assert.ok(decode_pdu(bytes(0x13, 0)) instanceof Error)
  assert.ok(decode_pdu(bytes(0x03, 0x0a, 0x00)) instanceof Error)
  assert.ok(decode_pdu(bytes(0x05, 0x03, 0x01, 0x00)) instanceof Error)
  assert.ok(decode_pdu(bytes(0x09, 2, 1, 0)) instanceof Error)
  assert.ok(decode_pdu(bytes(0x10, 5, 0, 5, 0, 0, 0, 0)) instanceof Error)
  const unknown = decode_pdu(bytes(0x01, 0x0a, 0x00, 0x00, 0x99))
  assert.ok(unknown.error_name.startsWith('Unknown'))
})

const create_fake_native = (options = {}) => {
  const calls = []
  const queue = []
  const sent = []
  const state = {
    send_chunk: options.send_chunk ?? 1024,
    clock: 0,
  }
  const native = {
    calls,
    sent,
    queue,
    state,
    async send(fd, chunk) {
      calls.push({ name: 'send', fd, chunk: chunk.slice() })
      const view = chunk.slice(0, state.send_chunk)
      sent.push(...view)
      return view.length
    },
    async recv(fd, capacity) {
      calls.push({ name: 'recv', fd, capacity })
      if (queue.length === 0) {
        const error = new Error('again')
        error.code = DXBT.AGAIN
        return error
      }
      const chunk = queue.shift()
      if (chunk.length <= capacity) return chunk
      queue.unshift(chunk.slice(capacity))
      return chunk.slice(0, capacity)
    },
  }
  return native
}

await test('ATT transport enforces MTU and reassembles fragmented L2CAP chunks', async () => {
  const native = create_fake_native({ send_chunk: 2 })
  const transport = create_att_transport({
    native,
    fd: 7,
    mtu: ATT_MTU_MIN,
    timeout_ms: 50,
    wait: async () => {},
  })
  const response = encode_exchange_mtu_response(247)
  native.queue.push(response.slice(0, 1), response.slice(1))
  const request = encode_exchange_mtu_request(247)
  const reply = await transport.request(request)
  assert.ok(!(reply instanceof Error), reply?.message)
  assert.equal(hex(reply), hex(response))
  assert.equal(hex(Uint8Array.from(native.sent)), hex(request))
  assert.equal(native.calls.filter((entry) => entry.name === 'send').length, 2)

  const oversized = await transport.request(encode_write_request(1, new Uint8Array(30)))
  assert.ok(oversized instanceof Error)
  assert.equal(native.calls.filter((entry) => entry.name === 'send').length, 2)
  assert.equal(await transport.set_mtu(64), null)
  assert.equal(transport.mtu(), 64)
  assert.ok(transport.set_mtu(ATT_MTU_MAX + 1) instanceof Error)

  const ignored = new Uint8Array(64)
  native.queue.push(encode_handle_value_notification(3, bytes(1, 2)))
  native.queue.push(encode_write_response())
  const events = []
  transport.set_handler(async (pdu) => {
    events.push(pdu)
    return null
  })
  const written = await transport.request(encode_write_request(3, bytes(9)))
  assert.equal(hex(written), hex(encode_write_response()))
  assert.equal(events.length, 1)
  assert.equal(events[0].op, ATT_OP.HANDLE_VALUE_NOTIFICATION)
  assert.equal(ignored.length, 64)
})

await test('ATT transport times out and polls queued notifications without waiting', async () => {
  const native = create_fake_native()
  let clock = 0
  const transport = create_att_transport({
    native,
    fd: 8,
    mtu: 23,
    timeout_ms: 25,
    now: () => clock,
    wait: async () => {
      clock += 10
    },
  })
  const timed_out = await transport.request(encode_exchange_mtu_request(247))
  assert.ok(timed_out instanceof Error)
  assert.match(timed_out.message, /timed out/)

  const seen = []
  transport.set_handler(async (pdu) => {
    seen.push(pdu.op)
    return null
  })
  native.queue.push(encode_handle_value_notification(4, bytes(0xaa)))
  const count = await transport.poll()
  assert.equal(count, 1)
  assert.deepEqual(seen, [ATT_OP.HANDLE_VALUE_NOTIFICATION])
})
