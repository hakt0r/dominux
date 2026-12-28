import { MGMT_INDEX_NONE, encode_frame } from './codec.js'
import { MGMT_EV, parse_bdaddr } from './events.js'

export const MGMT_OP = Object.freeze({
  READ_VERSION: 0x0001,
  READ_COMMANDS: 0x0002,
  READ_INDEX_LIST: 0x0003,
  READ_INFO: 0x0004,
  SET_POWERED: 0x0005,
  SET_DISCOVERABLE: 0x0006,
  SET_CONNECTABLE: 0x0007,
  SET_FAST_CONNECTABLE: 0x0008,
  SET_BONDABLE: 0x0009,
  SET_LINK_SECURITY: 0x000a,
  SET_SSP: 0x000b,
  SET_HS: 0x000c,
  SET_LE: 0x000d,
  SET_DEV_CLASS: 0x000e,
  SET_LOCAL_NAME: 0x000f,
  ADD_UUID: 0x0010,
  REMOVE_UUID: 0x0011,
  LOAD_LINK_KEYS: 0x0012,
  LOAD_LONG_TERM_KEYS: 0x0013,
  DISCONNECT: 0x0014,
  GET_CONNECTIONS: 0x0015,
  PIN_CODE_REPLY: 0x0016,
  PIN_CODE_NEG_REPLY: 0x0017,
  SET_IO_CAPABILITY: 0x0018,
  PAIR_DEVICE: 0x0019,
  CANCEL_PAIR_DEVICE: 0x001a,
  UNPAIR_DEVICE: 0x001b,
  USER_CONFIRM_REPLY: 0x001c,
  USER_CONFIRM_NEG_REPLY: 0x001d,
  USER_PASSKEY_REPLY: 0x001e,
  USER_PASSKEY_NEG_REPLY: 0x001f,
  READ_LOCAL_OOB_DATA: 0x0020,
  ADD_REMOTE_OOB_DATA: 0x0021,
  REMOVE_REMOTE_OOB_DATA: 0x0022,
  START_DISCOVERY: 0x0023,
  STOP_DISCOVERY: 0x0024,
  CONFIRM_NAME: 0x0025,
  BLOCK_DEVICE: 0x0026,
  UNBLOCK_DEVICE: 0x0027,
  SET_DEVICE_ID: 0x0028,
  SET_ADVERTISING: 0x0029,
  SET_BREDR: 0x002a,
  SET_STATIC_ADDRESS: 0x002b,
  SET_SCAN_PARAMS: 0x002c,
  SET_SECURE_CONN: 0x002d,
  SET_DEBUG_KEYS: 0x002e,
  SET_PRIVACY: 0x002f,
  LOAD_IRKS: 0x0030,
  GET_CONN_INFO: 0x0031,
  GET_CLOCK_INFO: 0x0032,
  ADD_DEVICE: 0x0033,
  REMOVE_DEVICE: 0x0034,
  LOAD_CONN_PARAM: 0x0035,
  START_SERVICE_DISCOVERY: 0x003a,
  ADD_ADVERTISING: 0x003e,
  REMOVE_ADVERTISING: 0x003f,
  START_LIMITED_DISCOVERY: 0x0041,
  SET_APPEARANCE: 0x0043,
  SET_WIDEBAND_SPEECH: 0x0047,
})

export const IO_CAPABILITY = Object.freeze({
  DISPLAY_ONLY: 0,
  DISPLAY_YES_NO: 1,
  KEYBOARD_ONLY: 2,
  NO_INPUT_NO_OUTPUT: 3,
  KEYBOARD_DISPLAY: 4,
})

export const DISCOV_TYPE = Object.freeze({
  BREDR: 0x01,
  LE: 0x06,
  INTERLEAVED: 0x07,
})

export const REQUEST_TIMEOUT_MS = 5000

const EMPTY = new Uint8Array(0)
const ZERO16 = new Uint8Array(16)
const ENCODER = new TextEncoder()

const checked_int = (value, min, max, name) => {
  if (!Number.isInteger(value) || value < min || value > max) throw new RangeError(`mgmt: ${name} out of range`)
  return value
}

const byte = (value, name) => checked_int(value, 0, 0xff, name)
const u16_field = (value, name) => checked_int(value, 0, 0xffff, name)
const u32_field = (value, name) => checked_int(value, 0, 0xffffffff, name)
const flag_byte = (value) => (value ? 1 : 0)

const concat = (parts) => {
  const size = parts.reduce((total, part) => total + part.length, 0)
  const out = new Uint8Array(size)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

const u16 = (value, name = 'value') => {
  const bytes = new Uint8Array(2)
  new DataView(bytes.buffer).setUint16(0, u16_field(value, name), true)
  return bytes
}

const u32 = (value, name = 'value') => {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setUint32(0, u32_field(value, name), true)
  return bytes
}

const u64 = (value, name = 'value') => {
  const big = typeof value === 'bigint' ? value : BigInt(Math.trunc(Number(value) || 0))
  if (big < 0n || big > 0xffffffffffffffffn) throw new RangeError(`mgmt: ${name} out of range`)
  const bytes = new Uint8Array(8)
  new DataView(bytes.buffer).setBigUint64(0, big, true)
  return bytes
}

const bytes16 = (value, name = 'key') => {
  if (value instanceof Uint8Array && value.length === 16) return value.slice()
  if (Array.isArray(value) && value.length === 16) return Uint8Array.from(value)
  throw new RangeError(`mgmt: ${name} must be 16 bytes`)
}

const bdaddr = (address) => {
  const parsed = parse_bdaddr(address)
  if (parsed instanceof Error) throw parsed
  return parsed
}

const addr_info = (address, address_type = 0) =>
  concat([bdaddr(address), Uint8Array.of(byte(address_type, 'address_type'))])

const text_field = (value, size, name) => {
  const out = new Uint8Array(size)
  const encoded = ENCODER.encode(String(value ?? ''))
  if (encoded.length > size - 1) throw new RangeError(`mgmt: ${name} is too long`)
  out.set(encoded, 0)
  return out
}

const frame = (opcode, index, payload = EMPTY) => encode_frame({ opcode, index, payload })

const set_flag = (index, opcode, value) => frame(opcode, index, Uint8Array.of(flag_byte(value)))

export const read_version = (index = MGMT_INDEX_NONE) => frame(MGMT_OP.READ_VERSION, index)
export const read_commands = (index = MGMT_INDEX_NONE) => frame(MGMT_OP.READ_COMMANDS, index)
export const read_index_list = (index = MGMT_INDEX_NONE) => frame(MGMT_OP.READ_INDEX_LIST, index)
export const read_info = (index) => frame(MGMT_OP.READ_INFO, index)

export const set_powered = (index, powered) => set_flag(index, MGMT_OP.SET_POWERED, powered)
export const set_dev_class = (index, major, minor) =>
  frame(MGMT_OP.SET_DEV_CLASS, index, Uint8Array.of(byte(major, 'major'), byte(minor, 'minor')))
export const set_local_name = (index, name, short_name = '') =>
  frame(MGMT_OP.SET_LOCAL_NAME, index, concat([
    text_field(name, 249, 'name'),
    text_field(short_name, 11, 'short_name'),
  ]))
export const set_connectable = (index, connectable) => set_flag(index, MGMT_OP.SET_CONNECTABLE, connectable)
export const set_bondable = (index, bondable) => set_flag(index, MGMT_OP.SET_BONDABLE, bondable)
export const set_ssp = (index, ssp) => set_flag(index, MGMT_OP.SET_SSP, ssp)
export const set_le = (index, le) => set_flag(index, MGMT_OP.SET_LE, le)
export const set_bredr = (index, bredr) => set_flag(index, MGMT_OP.SET_BREDR, bredr)
export const set_secure_conn = (index, secure = true) => set_flag(index, MGMT_OP.SET_SECURE_CONN, secure)
export const set_appearance = (index, appearance) =>
  frame(MGMT_OP.SET_APPEARANCE, index, u16(appearance, 'appearance'))
export const set_discoverable = (index, discoverable, timeout = 0) =>
  frame(MGMT_OP.SET_DISCOVERABLE, index, concat([
    Uint8Array.of(flag_byte(discoverable)),
    u16(timeout, 'timeout'),
  ]))

export const add_uuid = (index, uuid, svc_hint = 0) =>
  frame(MGMT_OP.ADD_UUID, index, concat([bytes16(uuid, 'uuid'), Uint8Array.of(byte(svc_hint, 'svc_hint'))]))
export const remove_uuid = (index, uuid) => frame(MGMT_OP.REMOVE_UUID, index, bytes16(uuid, 'uuid'))

export const set_io_capability = (index, capability = IO_CAPABILITY.KEYBOARD_DISPLAY) =>
  frame(MGMT_OP.SET_IO_CAPABILITY, index, Uint8Array.of(byte(capability, 'io_capability')))
export const set_device_id = (index, { source = 0, vendor = 0, product = 0, version = 0 } = {}) =>
  frame(MGMT_OP.SET_DEVICE_ID, index, concat([
    u16(source, 'source'),
    u16(vendor, 'vendor'),
    u16(product, 'product'),
    u16(version, 'version'),
  ]))
export const set_static_address = (index, address) =>
  frame(MGMT_OP.SET_STATIC_ADDRESS, index, bdaddr(address))
export const set_scan_params = (index, { interval = 0, window = 0 } = {}) =>
  frame(MGMT_OP.SET_SCAN_PARAMS, index, concat([u16(interval, 'interval'), u16(window, 'window')]))
export const set_privacy = (index, privacy, irk = ZERO16) =>
  frame(MGMT_OP.SET_PRIVACY, index, concat([Uint8Array.of(flag_byte(privacy)), bytes16(irk, 'irk')]))

export const start_discovery = (index, type = DISCOV_TYPE.INTERLEAVED) =>
  frame(MGMT_OP.START_DISCOVERY, index, Uint8Array.of(byte(type, 'discovery type')))
export const stop_discovery = (index, type = DISCOV_TYPE.INTERLEAVED) =>
  frame(MGMT_OP.STOP_DISCOVERY, index, Uint8Array.of(byte(type, 'discovery type')))

export const pair_device = (index, address, io_cap = IO_CAPABILITY.KEYBOARD_DISPLAY, address_type = 0) =>
  frame(MGMT_OP.PAIR_DEVICE, index, concat([
    addr_info(address, address_type),
    Uint8Array.of(byte(io_cap, 'io_capability')),
  ]))
export const cancel_pair_device = (index, address, address_type = 0) =>
  frame(MGMT_OP.CANCEL_PAIR_DEVICE, index, addr_info(address, address_type))
export const unpair_device = (index, address, address_type = 0, disconnect = false) =>
  frame(MGMT_OP.UNPAIR_DEVICE, index, concat([
    addr_info(address, address_type),
    Uint8Array.of(flag_byte(disconnect)),
  ]))

export const pin_code_reply = (index, address, pin, address_type = 0) => {
  const encoded = ENCODER.encode(String(pin ?? ''))
  if (encoded.length === 0 || encoded.length > 16) throw new RangeError('mgmt: PIN must be 1..16 bytes')
  const code = new Uint8Array(16)
  code.set(encoded, 0)
  return frame(MGMT_OP.PIN_CODE_REPLY, index, concat([
    addr_info(address, address_type),
    Uint8Array.of(encoded.length),
    code,
  ]))
}
export const pin_code_neg_reply = (index, address, address_type = 0) =>
  frame(MGMT_OP.PIN_CODE_NEG_REPLY, index, addr_info(address, address_type))

export const user_confirm_reply = (index, address, address_type = 0) =>
  frame(MGMT_OP.USER_CONFIRM_REPLY, index, addr_info(address, address_type))
export const user_confirm_neg_reply = (index, address, address_type = 0) =>
  frame(MGMT_OP.USER_CONFIRM_NEG_REPLY, index, addr_info(address, address_type))
export const user_passkey_reply = (index, address, passkey, address_type = 0) =>
  frame(MGMT_OP.USER_PASSKEY_REPLY, index, concat([
    addr_info(address, address_type),
    u32(passkey, 'passkey'),
  ]))
export const user_passkey_neg_reply = (index, address, address_type = 0) =>
  frame(MGMT_OP.USER_PASSKEY_NEG_REPLY, index, addr_info(address, address_type))

const link_key_bytes = (entry) => concat([
  addr_info(entry.address, entry.address_type ?? 0),
  Uint8Array.of(byte(entry.type ?? 0, 'link_key.type')),
  bytes16(entry.key, 'link_key.key'),
  Uint8Array.of(byte(entry.pin_len ?? 0, 'link_key.pin_len')),
])

export const load_link_keys = (index, keys, debug_keys = false) => {
  if (!Array.isArray(keys)) throw new TypeError('mgmt: keys must be an array')
  return frame(MGMT_OP.LOAD_LINK_KEYS, index, concat([
    Uint8Array.of(flag_byte(debug_keys)),
    u16(keys.length, 'key_count'),
    ...keys.map(link_key_bytes),
  ]))
}

const ltk_bytes = (entry) => concat([
  addr_info(entry.address, entry.address_type ?? 0),
  Uint8Array.of(
    byte(entry.type ?? 0, 'long_term_key.type'),
    byte(entry.initiator ?? 0, 'long_term_key.initiator'),
    byte(entry.enc_size ?? 16, 'long_term_key.enc_size'),
  ),
  u16(entry.ediv ?? 0, 'long_term_key.ediv'),
  u64(entry.rand ?? 0n, 'long_term_key.rand'),
  bytes16(entry.key, 'long_term_key.key'),
])

export const load_long_term_keys = (index, keys) => {
  if (!Array.isArray(keys)) throw new TypeError('mgmt: keys must be an array')
  return frame(MGMT_OP.LOAD_LONG_TERM_KEYS, index, concat([
    u16(keys.length, 'key_count'),
    ...keys.map(ltk_bytes),
  ]))
}

const irk_bytes = (entry) => concat([
  addr_info(entry.address, entry.address_type ?? 0),
  bytes16(entry.key, 'irk.key'),
])

export const load_irks = (index, irks) => {
  if (!Array.isArray(irks)) throw new TypeError('mgmt: irks must be an array')
  return frame(MGMT_OP.LOAD_IRKS, index, concat([
    u16(irks.length, 'irk_count'),
    ...irks.map(irk_bytes),
  ]))
}

export const disconnect = (index, address, address_type = 0) =>
  frame(MGMT_OP.DISCONNECT, index, addr_info(address, address_type))
export const get_connections = (index) => frame(MGMT_OP.GET_CONNECTIONS, index)
export const add_device = (index, address, address_type = 0, action = 0) =>
  frame(MGMT_OP.ADD_DEVICE, index, concat([
    addr_info(address, address_type),
    Uint8Array.of(byte(action, 'action')),
  ]))
export const remove_device = (index, address, address_type = 0) =>
  frame(MGMT_OP.REMOVE_DEVICE, index, addr_info(address, address_type))
export const block_device = (index, address, address_type = 0) =>
  frame(MGMT_OP.BLOCK_DEVICE, index, addr_info(address, address_type))
export const unblock_device = (index, address, address_type = 0) =>
  frame(MGMT_OP.UNBLOCK_DEVICE, index, addr_info(address, address_type))

export const request_key = (opcode, index) => ((opcode & 0xffff) * 0x10000) + (index & 0xffff)

export const is_reply_event = (event) =>
  event !== null &&
  typeof event === 'object' &&
  (event.event === MGMT_EV.CMD_COMPLETE || event.event === MGMT_EV.CMD_STATUS)

export const request_expired = (request, now, timeout_ms = REQUEST_TIMEOUT_MS) =>
  now - request.sent_at > (request.timeout_ms ?? timeout_ms)

export const match_reply = (request, event, now, timeout_ms = REQUEST_TIMEOUT_MS) => {
  if (request === null || request === undefined || !is_reply_event(event)) return false
  if (event.opcode !== request.opcode || event.index !== request.index) return false
  return !request_expired(request, now, timeout_ms)
}

export const expire_requests = (requests, now, timeout_ms = REQUEST_TIMEOUT_MS) =>
  requests.filter((request) => request_expired(request, now, timeout_ms))
