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

export const ADDR = 'AA:BB:CC:DD:EE:FF'
export const ADDR2 = '11:22:33:44:55:66'
export const B = (...values) => Uint8Array.from(values)
export const hex = (bytes) => [...bytes].map((value) => value.toString(16).padStart(2, '0')).join('')
export const range16 = (start = 0) => Uint8Array.from({ length: 16 }, (_, index) => start + index)
export const addr_info = (address, type = 0) => [...parse_bdaddr(address), type]
