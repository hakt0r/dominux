import { assert, test } from 'test:runner'
import {
  create_accumulator,
  decode_frame,
  decode_header,
  encode_frame,
  encode_header,
  HCI_DEV_NONE,
  MGMT_HDR_SIZE,
  MGMT_INDEX_NONE,
} from '../src/bt/mgmt/codec.js'
import {
  add_device,
  add_uuid,
  cancel_pair_device,
  disconnect,
  DISCOV_TYPE,
  expire_requests,
  get_connections,
  IO_CAPABILITY,
  load_irks,
  load_link_keys,
  load_long_term_keys,
  match_reply,
  MGMT_OP,
  pair_device,
  pin_code_neg_reply,
  pin_code_reply,
  read_commands,
  read_index_list,
  read_info,
  read_version,
  remove_device,
  remove_uuid,
  request_key,
  set_bondable,
  set_connectable,
  set_dev_class,
  set_device_id,
  set_discoverable,
  set_io_capability,
  set_le,
  set_local_name,
  set_powered,
  set_privacy,
  set_scan_params,
  set_ssp,
  set_static_address,
  start_discovery,
  stop_discovery,
  unpair_device,
  user_confirm_neg_reply,
  user_confirm_reply,
  user_passkey_neg_reply,
  user_passkey_reply,
} from '../src/bt/mgmt/ops.js'
import {
  ADDRESS_TYPE,
  decode_event,
  decode_raw_event,
  format_bdaddr,
  MGMT_EV,
  parse_bdaddr,
  SETTINGS,
  STATUS,
  status_error,
} from '../src/bt/mgmt/events.js'
import { ADDR, ADDR2, addr_info, B, hex, range16 } from './bt-mgmt-helpers.js'
await test('event decoders return bounds-safe error values for truncated and unknown frames', () => {
  assert.ok(decode_event(MGMT_EV.CMD_COMPLETE, 0, B(1, 0)) instanceof Error)
  assert.ok(decode_event(MGMT_EV.NEW_LINK_KEY, 0, B(1, 2, 3)) instanceof Error)
  assert.ok(decode_event(MGMT_EV.DEVICE_FOUND, 0, B(...addr_info(ADDR), 0)) instanceof Error)
  assert.ok(decode_event(MGMT_EV.DEVICE_FOUND, 0, B(...addr_info(ADDR), 0, 0, 0, 0, 0, 4, 0, 1, 2)) instanceof Error)
  assert.ok(decode_event(0xffff, 0, B()) instanceof Error)
  assert.ok(decode_event(MGMT_EV.NEW_SETTINGS, 0, 'nope') instanceof Error)
  assert.ok(decode_event('x', 0, B()) instanceof Error)
  assert.ok(format_bdaddr(B(1, 2, 3)) instanceof Error)
  assert.ok(parse_bdaddr('ZZ:00:00:00:00:00') instanceof Error)
})
await test('BD_ADDR conversion flips byte order and round-trips text', () => {
  const wire = parse_bdaddr('AA:BB:CC:DD:EE:FF')
  assert.deepEqual([...wire], [0xff, 0xee, 0xdd, 0xcc, 0xbb, 0xaa])
  assert.equal(format_bdaddr(wire), 'AA:BB:CC:DD:EE:FF')
  assert.equal(format_bdaddr(parse_bdaddr('00:11:22:33:44:55')), '00:11:22:33:44:55')
  assert.deepEqual([...parse_bdaddr('aa:bb:cc:dd:ee:ff')], [...wire])
})
