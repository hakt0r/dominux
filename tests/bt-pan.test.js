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
  assert.equal(to_hex(encode_filter_rsp(BNEP_CONTROL.FILTER_MULTI_ADDR_RSP, BNEP_FILTER_RESPONSE.SUCCESS)), '01060000')

  const frame = encode_ethernet({
    destination: 'ff:ff:ff:ff:ff:ff',
    source: '00:11:22:33:44:55',
    ether_type: 0x0800,
    payload: Uint8Array.of(0x45, 0x00),
  })
  assert.equal(to_hex(frame), '00ffffffffffff00112233445508004500')
  const decoded_frame = decode_bnep(frame)
  assert.deepEqual({
    destination: decoded_frame.destination,
    source: decoded_frame.source,
    ether_type: decoded_frame.ether_type,
    payload: [...decoded_frame.payload],
  }, { destination: 'ff:ff:ff:ff:ff:ff', source: '00:11:22:33:44:55', ether_type: 0x0800, payload: [0x45, 0x00] })
  const compressed = encode_ethernet({
    destination: 'ff:ff:ff:ff:ff:ff',
    source: '00:11:22:33:44:55',
    ether_type: 0x86dd,
    payload: Uint8Array.of(0x60),
    compressed: 'both',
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
