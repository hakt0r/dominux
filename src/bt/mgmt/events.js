import { MGMT_HDR_SIZE } from './codec.js'
import { EMPTY } from '../bytes.js'
import { ADDRESS_PATTERN } from '../address.js'
export const MGMT_EV = Object.freeze({
  CMD_COMPLETE: 0x0001,
  CMD_STATUS: 0x0002,
  CONTROLLER_ERROR: 0x0003,
  INDEX_ADDED: 0x0004,
  INDEX_REMOVED: 0x0005,
  NEW_SETTINGS: 0x0006,
  CLASS_OF_DEV_CHANGED: 0x0007,
  LOCAL_NAME_CHANGED: 0x0008,
  NEW_LINK_KEY: 0x0009,
  NEW_LONG_TERM_KEY: 0x000a,
  DEVICE_CONNECTED: 0x000b,
  DEVICE_DISCONNECTED: 0x000c,
  CONNECT_FAILED: 0x000d,
  PIN_CODE_REQUEST: 0x000e,
  USER_CONFIRM_REQUEST: 0x000f,
  USER_PASSKEY_REQUEST: 0x0010,
  AUTH_FAILED: 0x0011,
  DEVICE_FOUND: 0x0012,
  DISCOVERING: 0x0013,
  DEVICE_BLOCKED: 0x0014,
  DEVICE_UNBLOCKED: 0x0015,
  DEVICE_UNPAIRED: 0x0016,
  PASSKEY_NOTIFY: 0x0017,
  NEW_IRK: 0x0018,
  NEW_CSRK: 0x0019,
  DEVICE_ADDED: 0x001a,
  DEVICE_REMOVED: 0x001b,
  NEW_CONN_PARAM: 0x001c,
  UNCONF_INDEX_ADDED: 0x001d,
  UNCONF_INDEX_REMOVED: 0x001e,
  NEW_CONFIG_OPTIONS: 0x001f,
  EXT_INDEX_ADDED: 0x0020,
  EXT_INDEX_REMOVED: 0x0021,
  LOCAL_OOB_DATA_UPDATED: 0x0022,
  ADVERTISING_ADDED: 0x0023,
  ADVERTISING_REMOVED: 0x0024,
  EXT_INFO_CHANGED: 0x0025,
  PHY_CONFIGURATION_CHANGED: 0x0026,
  EXP_FEATURE_CHANGED: 0x0027,
  DEVICE_FLAGS_CHANGED: 0x002a,
})
export const SETTINGS = Object.freeze({
  POWERED: 1 << 0,
  CONNECTABLE: 1 << 1,
  FAST_CONNECTABLE: 1 << 2,
  DISCOVERABLE: 1 << 3,
  BONDABLE: 1 << 4,
  LINK_SECURITY: 1 << 5,
  SSP: 1 << 6,
  BREDR: 1 << 7,
  HS: 1 << 8,
  LE: 1 << 9,
  ADVERTISING: 1 << 10,
  SECURE_CONN: 1 << 11,
  DEBUG_KEYS: 1 << 12,
  PRIVACY: 1 << 13,
  CONFIGURATION: 1 << 14,
  STATIC_ADDRESS: 1 << 15,
  PHY_CONFIGURATION: 1 << 16,
  WIDEBAND_SPEECH: 1 << 17,
})
export const STATUS = Object.freeze({
  SUCCESS: 0x00,
  UNKNOWN_COMMAND: 0x01,
  NOT_CONNECTED: 0x02,
  FAILED: 0x03,
  CONNECT_FAILED: 0x04,
  AUTH_FAILED: 0x05,
  NOT_PAIRED: 0x06,
  NO_RESOURCES: 0x07,
  TIMEOUT: 0x08,
  ALREADY_CONNECTED: 0x09,
  BUSY: 0x0a,
  REJECTED: 0x0b,
  NOT_SUPPORTED: 0x0c,
  INVALID_PARAMS: 0x0d,
  DISCONNECTED: 0x0e,
  NOT_POWERED: 0x0f,
  CANCELLED: 0x10,
  INVALID_INDEX: 0x11,
  RFKILLED: 0x12,
  ALREADY_PAIRED: 0x13,
  PERMISSION_DENIED: 0x14,
})
export const ADDRESS_TYPE = Object.freeze({ BREDR: 0x00, LE_PUBLIC: 0x01, LE_RANDOM: 0x02 })
const STATUS_ERROR = Object.freeze({
  0x01: 'org.bluez.Error.NotSupported',
  0x02: 'org.bluez.Error.NotReady',
  0x03: 'org.bluez.Error.Failed',
  0x04: 'org.bluez.Error.Failed',
  0x05: 'org.bluez.Error.NotAuthorized',
  0x06: 'org.bluez.Error.NotAuthorized',
  0x07: 'org.bluez.Error.NotAvailable',
  0x08: 'org.bluez.Error.Failed',
  0x09: 'org.bluez.Error.AlreadyExists',
  0x0a: 'org.bluez.Error.InProgress',
  0x0b: 'org.bluez.Error.Rejected',
  0x0c: 'org.bluez.Error.NotSupported',
  0x0d: 'org.bluez.Error.InvalidArguments',
  0x0e: 'org.bluez.Error.NotReady',
  0x0f: 'org.bluez.Error.NotReady',
  0x10: 'org.bluez.Error.Canceled',
  0x11: 'org.bluez.Error.DoesNotExist',
  0x12: 'org.bluez.Error.NotReady',
  0x13: 'org.bluez.Error.AlreadyExists',
  0x14: 'org.bluez.Error.NotAuthorized',
})

const view_of = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const hex_byte = (value) => value.toString(16).padStart(2, '0')
const reversed_hex = (bytes, offset) =>
  [5, 4, 3, 2, 1, 0].map((index) => hex_byte(bytes[offset + index]).toUpperCase()).join(':')
export const status_error = (status) =>
  status === STATUS.SUCCESS ? null : (STATUS_ERROR[status] ?? 'org.bluez.Error.Failed')
// bdaddr_t is little-endian on the wire: AA:BB:CC:DD:EE:FF is [FF, EE, DD, CC, BB, AA].
export const parse_bdaddr = (text) => {
  if (typeof text !== 'string' || !ADDRESS_PATTERN.test(text)) return new Error('bt: invalid BD_ADDR')
  return Uint8Array.from(text.split(':').map((part) => parseInt(part, 16)).reverse())
}
export const format_bdaddr = (bytes) => {
  if (!(bytes instanceof Uint8Array) || bytes.length < 6) return new Error('bt: BD_ADDR needs 6 bytes')
  return reversed_hex(bytes, 0)
}
const addr_info_at = (bytes, offset) =>
  bytes.length < offset + 7
    ? null
    : { address: bytes.length < offset + 6 ? null : reversed_hex(bytes, offset), address_type: bytes[offset + 6] }
const link_key_at = (bytes, offset) => {
  const addr = addr_info_at(bytes, offset)
  if (addr === null) return null
  return { ...addr, type: bytes[offset + 7], key: bytes.slice(offset + 8, offset + 24), pin_len: bytes[offset + 24] }
}
const ltk_at = (bytes, offset) => {
  const addr = addr_info_at(bytes, offset)
  if (addr === null) return null
  const view = view_of(bytes)
  return {
    ...addr,
    type: bytes[offset + 7],
    initiator: bytes[offset + 8],
    enc_size: bytes[offset + 9],
    ediv: view.getUint16(offset + 10, true),
    rand: view.getBigUint64(offset + 12, true),
    key: bytes.slice(offset + 20, offset + 36),
  }
}
const irk_at = (bytes, offset) => {
  const addr = addr_info_at(bytes, offset)
  return addr === null ? null : { ...addr, key: bytes.slice(offset + 7, offset + 23) }
}
const csrk_at = (bytes, offset) => {
  const addr = addr_info_at(bytes, offset)
  return addr === null ? null : { ...addr, type: bytes[offset + 7], key: bytes.slice(offset + 8, offset + 24) }
}
const truncated = (what, need, got) => new Error(`mgmt: truncated ${what}: need ${need} bytes, got ${got}`)
const need = (payload, size, name) => (payload.length < size ? truncated(name, size, payload.length) : null)
const decode_cmd = (payload, name, with_data) => {
  if (payload.length < 3) return truncated(name, 3, payload.length)
  const head = { opcode: view_of(payload).getUint16(0, true), status: payload[2], error: status_error(payload[2]) }
  return with_data ? { ...head, data: payload.slice(3) } : head
}
const decode_controller_error = (payload) =>
  payload.length < 1 ? truncated('controller_error', 1, payload.length) : { error_code: payload[0] }
const decode_new_settings = (payload) =>
  payload.length < 4 ? truncated('new_settings', 4, payload.length) : { settings: view_of(payload).getUint32(0, true) }
const decode_new_link_key = (payload) => {
  const bad = need(payload, 26, 'new_link_key')
  if (bad) return bad
  const key = link_key_at(payload, 1)
  return key === null ? truncated('new_link_key', 26, payload.length) : { store_hint: payload[0] !== 0, key }
}
const decode_new_long_term_key = (payload) => {
  const bad = need(payload, 37, 'new_long_term_key')
  if (bad) return bad
  const key = ltk_at(payload, 1)
  return key === null ? truncated('new_long_term_key', 37, payload.length) : { store_hint: payload[0] !== 0, key }
}
const decode_new_irk = (payload) => {
  const bad = need(payload, 30, 'new_irk')
  if (bad) return bad
  const irk = irk_at(payload, 7)
  return irk === null
    ? truncated('new_irk', 30, payload.length)
    : { store_hint: payload[0] !== 0, rpa: reversed_hex(payload, 1), irk }
}
const decode_new_csrk = (payload) => {
  const bad = need(payload, 25, 'new_csrk')
  if (bad) return bad
  const key = csrk_at(payload, 1)
  return key === null ? truncated('new_csrk', 25, payload.length) : { store_hint: payload[0] !== 0, key }
}
const eir_block = (payload, offset, length) => {
  const end = offset + length
  return end > payload.length ? truncated('eir', end, payload.length) : { eir: payload.slice(offset, end) }
}
const decode_device_connected = (payload) => {
  const bad = need(payload, 13, 'device_connected')
  if (bad) return bad
  const view = view_of(payload)
  const block = eir_block(payload, 13, view.getUint16(11, true))
  if (block instanceof Error) return block
  return { ...addr_info_at(payload, 0), flags: view.getUint32(7, true), ...block }
}
const addr_event = (
  payload,
  name,
  min,
) => (payload.length < min ? truncated(name, min, payload.length) : addr_info_at(payload, 0))
const addr_with_byte = (payload, name, min, field) => {
  const addr = addr_event(payload, name, min)
  if (addr instanceof Error || addr === null) return addr ?? truncated(name, min, payload.length)
  return { ...addr, [field]: payload[7], ...(field === 'status' ? { error: status_error(payload[7]) } : {}) }
}
const decode_user_confirm_request = (payload) => {
  const bad = need(payload, 12, 'user_confirm_request')
  if (bad) return bad
  return { ...addr_info_at(payload, 0), confirm_hint: payload[7], value: view_of(payload).getUint32(8, true) }
}
const decode_device_found = (payload) => {
  const bad = need(payload, 14, 'device_found')
  if (bad) return bad
  const view = view_of(payload)
  const block = eir_block(payload, 14, view.getUint16(12, true))
  if (block instanceof Error) return block
  return { ...addr_info_at(payload, 0), rssi: view.getInt8(7), flags: view.getUint32(8, true), ...block }
}
const decode_discovering = (payload) =>
  payload.length < 2 ? truncated('discovering', 2, payload.length) : { type: payload[0], discovering: payload[1] !== 0 }
const addr_only = (name) => (payload) => {
  const addr = addr_event(payload, name, 7)
  return addr === null ? truncated(name, 7, payload.length) : addr
}
const decode_passkey_notify = (payload) => {
  const bad = need(payload, 12, 'passkey_notify')
  if (bad) return bad
  return { ...addr_info_at(payload, 0), passkey: view_of(payload).getUint32(7, true), entered: payload[11] }
}
const DECODERS = Object.freeze({
  [MGMT_EV.CMD_COMPLETE]: (p) => decode_cmd(p, 'cmd_complete', true),
  [MGMT_EV.CMD_STATUS]: (p) => decode_cmd(p, 'cmd_status', false),
  [MGMT_EV.CONTROLLER_ERROR]: decode_controller_error,
  [MGMT_EV.INDEX_ADDED]: () => ({}),
  [MGMT_EV.INDEX_REMOVED]: () => ({}),
  [MGMT_EV.NEW_SETTINGS]: decode_new_settings,
  [MGMT_EV.NEW_LINK_KEY]: decode_new_link_key,
  [MGMT_EV.NEW_LONG_TERM_KEY]: decode_new_long_term_key,
  [MGMT_EV.DEVICE_CONNECTED]: decode_device_connected,
  [MGMT_EV.DEVICE_DISCONNECTED]: (p) => addr_with_byte(p, 'device_disconnected', 8, 'reason'),
  [MGMT_EV.CONNECT_FAILED]: (p) => addr_with_byte(p, 'connect_failed', 8, 'status'),
  [MGMT_EV.PIN_CODE_REQUEST]: (p) => {
    const addr = addr_event(p, 'pin_code_request', 8)
    if (addr instanceof Error || addr === null) return addr ?? truncated('pin_code_request', 8, p.length)
    return { ...addr, secure: p[7] !== 0 }
  },
  [MGMT_EV.USER_CONFIRM_REQUEST]: decode_user_confirm_request,
  [MGMT_EV.USER_PASSKEY_REQUEST]: (p) => addr_event(p, 'user_passkey_request', 7),
  [MGMT_EV.AUTH_FAILED]: (p) => addr_with_byte(p, 'auth_failed', 8, 'status'),
  [MGMT_EV.DEVICE_FOUND]: decode_device_found,
  [MGMT_EV.DISCOVERING]: decode_discovering,
  [MGMT_EV.DEVICE_BLOCKED]: addr_only('device_blocked'),
  [MGMT_EV.DEVICE_UNBLOCKED]: addr_only('device_unblocked'),
  [MGMT_EV.DEVICE_UNPAIRED]: addr_only('device_unpaired'),
  [MGMT_EV.PASSKEY_NOTIFY]: decode_passkey_notify,
  [MGMT_EV.NEW_IRK]: decode_new_irk,
  [MGMT_EV.NEW_CSRK]: decode_new_csrk,
  [MGMT_EV.DEVICE_ADDED]: (p) => addr_with_byte(p, 'device_added', 8, 'action'),
  [MGMT_EV.DEVICE_REMOVED]: addr_only('device_removed'),
})
export const decode_event = (opcode, index, payload = EMPTY) => {
  if (!Number.isInteger(opcode) || !Number.isInteger(index)) return new Error('mgmt: invalid event header')
  if (!(payload instanceof Uint8Array)) return new Error('mgmt: event payload must be a Uint8Array')
  const decode = DECODERS[opcode]
  if (decode === undefined) return new Error(`mgmt: unknown event 0x${opcode.toString(16)}`)
  const body = decode(payload)
  return body instanceof Error ? body : { event: opcode, index, ...body }
}
export const decode_raw_event = (bytes) => {
  if (!(bytes instanceof Uint8Array) || bytes.length < MGMT_HDR_SIZE) return new Error('mgmt: truncated event')
  const view = view_of(bytes)
  if (bytes.length !== MGMT_HDR_SIZE + view.getUint16(4, true)) return new Error('mgmt: event length mismatch')
  return decode_event(view.getUint16(0, true), view.getUint16(2, true), bytes.slice(MGMT_HDR_SIZE))
}
