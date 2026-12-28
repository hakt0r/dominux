import { ATT_ERROR_NAME, ATT_MTU_MAX, ATT_MTU_MIN, ATT_OP } from './constants.js'
import { read_u16le } from '../../bytes.js'
import { decode_uuid_bytes } from './uuid.js'
const fail = (message) => new Error(`att: ${message}`)
const incomplete = (message) => Object.assign(new Error(`att: ${message}`), { incomplete: true })
const need = (bytes, offset, count, what) => (offset + count <= bytes.length ? null : incomplete(`truncated ${what}`))
const exact = (bytes, size, what) =>
  bytes.length === size
    ? null
    : (bytes.length < size ? incomplete(`truncated ${what}`) : fail(`invalid ${what} length`))
const check_range = (start, end) => (start > end ? fail('invalid handle range') : null)
const failed = (value) => value instanceof Error
const decode_error = (bytes) => {
  const bad = exact(bytes, 5, 'error response')
  if (bad) return bad
  const error = bytes[4]
  return {
    op: ATT_OP.ERROR_RESPONSE,
    request_op: bytes[1],
    handle: read_u16le(bytes, 2),
    error,
    error_name: ATT_ERROR_NAME[error] ?? `Unknown(0x${error.toString(16)})`,
  }
}
const decode_exchange = (bytes, op) => {
  const bad = exact(bytes, 3, 'exchange MTU')
  if (bad) return bad
  const mtu = read_u16le(bytes, 1)
  if (mtu < ATT_MTU_MIN || mtu > ATT_MTU_MAX) return fail('MTU out of range')
  return { op, mtu }
}
const range_request = (bytes, op, min, what = 'request') => {
  if (bytes.length < min) return incomplete(`truncated ${what}`)
  const start = read_u16le(bytes, 1)
  const end = read_u16le(bytes, 3)
  const bad = check_range(start, end)
  return bad ?? { op, start_handle: start, end_handle: end }
}
const decode_find_information_response = (bytes) => {
  const short = need(bytes, 0, 2, 'find information response')
  if (short) return short
  const format = bytes[1]
  if (format !== 0x01 && format !== 0x02) return fail('invalid find information format')
  const uuid_size = format === 0x01 ? 2 : 16
  const entry_size = 2 + uuid_size
  if ((bytes.length - 2) % entry_size !== 0) return incomplete('truncated find information entry')
  const entries = []
  for (let offset = 2; offset < bytes.length; offset += entry_size) {
    const uuid = decode_uuid_bytes(bytes, offset + 2, uuid_size)
    if (failed(uuid)) return uuid
    entries.push({ handle: read_u16le(bytes, offset), uuid })
  }
  return { op: ATT_OP.FIND_INFORMATION_RESPONSE, format, entries }
}
const decode_find_by_type_value_request = (bytes) => {
  if (bytes.length < 7) return incomplete('truncated find by type value request')
  const start = read_u16le(bytes, 1)
  const end = read_u16le(bytes, 3)
  const bad = check_range(start, end)
  if (failed(bad)) return bad
  const uuid = decode_uuid_bytes(bytes, 5, 2)
  if (failed(uuid)) return uuid
  return { op: ATT_OP.FIND_BY_TYPE_VALUE_REQUEST, start_handle: start, end_handle: end, uuid, value: bytes.slice(7) }
}
const decode_find_by_type_value_response = (bytes) => {
  if (bytes.length < 1) return incomplete('truncated find by type value response')
  if ((bytes.length - 1) % 2 !== 0) return incomplete('truncated find by type value handle')
  const handles = []
  for (let offset = 1; offset < bytes.length; offset += 2) handles.push(read_u16le(bytes, offset))
  return { op: ATT_OP.FIND_BY_TYPE_VALUE_RESPONSE, handles }
}
const decode_uuids = (bytes, offset) => {
  const remaining = bytes.length - offset
  if (remaining === 16) {
    const uuid = decode_uuid_bytes(bytes, offset, 16)
    return failed(uuid) ? uuid : [uuid]
  }
  if (remaining < 2 || remaining % 2 !== 0) return incomplete('truncated read by type UUID')
  const list = []
  for (let at = offset; at < bytes.length; at += 2) {
    const uuid = decode_uuid_bytes(bytes, at, 2)
    if (failed(uuid)) return uuid
    list.push(uuid)
  }
  return list
}
const decode_read_by_type_request = (bytes) => {
  const range = range_request(bytes, ATT_OP.READ_BY_TYPE_REQUEST, 7, 'read by type request')
  if (failed(range)) return range
  const uuids = decode_uuids(bytes, 5)
  return failed(uuids) ? uuids : { ...range, uuids }
}
const decode_paired_response = (bytes, op) => {
  if (bytes.length < 2) return incomplete('truncated paired response')
  const length = bytes[1]
  if (length < 3) return fail('invalid entry length')
  if ((bytes.length - 2) % length !== 0) return incomplete('truncated paired response entry')
  const entries = []
  for (let offset = 2; offset < bytes.length; offset += length) {
    entries.push({ handle: read_u16le(bytes, offset), value: bytes.slice(offset + 2, offset + length) })
  }
  return { op, length, entries }
}
const decode_read_by_group_type_request = (bytes) => {
  const range = range_request(bytes, ATT_OP.READ_BY_GROUP_TYPE_REQUEST, 7, 'read by group type request')
  if (failed(range)) return range
  if (bytes.length !== 7 && bytes.length !== 21) return fail('invalid group type UUID size')
  const uuid = decode_uuid_bytes(bytes, 5, bytes.length === 7 ? 2 : 16)
  return failed(uuid) ? uuid : { ...range, uuid }
}
const decode_read_request = (bytes) => {
  const bad = exact(bytes, 3, 'read request')
  return bad ?? { op: ATT_OP.READ_REQUEST, handle: read_u16le(bytes, 1) }
}
const decode_read_blob_request = (bytes) => {
  const bad = exact(bytes, 5, 'read blob request')
  return bad ?? { op: ATT_OP.READ_BLOB_REQUEST, handle: read_u16le(bytes, 1), offset: read_u16le(bytes, 3) }
}
const decode_handles = (bytes, op, what) => {
  if (bytes.length < 5) return incomplete(`truncated ${what}`)
  if ((bytes.length - 1) % 2 !== 0) return incomplete(`truncated ${what} handle`)
  const handles = []
  for (let offset = 1; offset < bytes.length; offset += 2) handles.push(read_u16le(bytes, offset))
  return { op, handles }
}
const decode_value_response = (bytes, op) =>
  bytes.length < 2 ? incomplete('truncated value response') : { op, value: bytes.slice(1) }
const decode_prepare_write = (bytes, op) =>
  bytes.length < 5
    ? incomplete('truncated prepare write')
    : { op, handle: read_u16le(bytes, 1), offset: read_u16le(bytes, 3), value: bytes.slice(5) }
const decode_handle_value = (bytes, op, what = 'handle value') =>
  bytes.length < 3 ? incomplete(`truncated ${what}`) : { op, handle: read_u16le(bytes, 1), value: bytes.slice(3) }
const decode_signed_write = (bytes) => {
  if (bytes.length < 15) return incomplete('truncated signed write command')
  const end = bytes.length - 12
  return {
    op: ATT_OP.SIGNED_WRITE_COMMAND,
    handle: read_u16le(bytes, 1),
    value: bytes.slice(3, end),
    signature: bytes.slice(end),
  }
}
const decode_empty = (bytes, op) => {
  const bad = exact(bytes, 1, 'empty response')
  return bad ?? { op }
}
const decode_execute_write = (bytes) => {
  const bad = exact(bytes, 2, 'execute write request')
  if (bad) return bad
  if (bytes[1] !== 0 && bytes[1] !== 1) return fail('invalid execute write flags')
  return { op: ATT_OP.EXECUTE_WRITE_REQUEST, flags: bytes[1] }
}
const decode_by_op = (bytes, op) => {
  switch (op) {
    case ATT_OP.ERROR_RESPONSE:
      return decode_error(bytes)
    case ATT_OP.EXCHANGE_MTU_REQUEST:
    case ATT_OP.EXCHANGE_MTU_RESPONSE:
      return decode_exchange(bytes, op)
    case ATT_OP.FIND_INFORMATION_REQUEST: {
      const bad = exact(bytes, 5, 'request')
      if (bad) return bad
      const start = read_u16le(bytes, 1)
      const end = read_u16le(bytes, 3)
      return check_range(start, end) ?? { op, start_handle: start, end_handle: end }
    }
    case ATT_OP.FIND_INFORMATION_RESPONSE:
      return decode_find_information_response(bytes)
    case ATT_OP.FIND_BY_TYPE_VALUE_REQUEST:
      return decode_find_by_type_value_request(bytes)
    case ATT_OP.FIND_BY_TYPE_VALUE_RESPONSE:
      return decode_find_by_type_value_response(bytes)
    case ATT_OP.READ_BY_TYPE_REQUEST:
      return decode_read_by_type_request(bytes)
    case ATT_OP.READ_BY_TYPE_RESPONSE:
    case ATT_OP.READ_BY_GROUP_TYPE_RESPONSE:
      return decode_paired_response(bytes, op)
    case ATT_OP.READ_BY_GROUP_TYPE_REQUEST:
      return decode_read_by_group_type_request(bytes)
    case ATT_OP.READ_REQUEST:
      return decode_read_request(bytes)
    case ATT_OP.READ_RESPONSE:
    case ATT_OP.READ_BLOB_RESPONSE:
    case ATT_OP.READ_MULTIPLE_RESPONSE:
      return decode_value_response(bytes, op)
    case ATT_OP.READ_BLOB_REQUEST:
      return decode_read_blob_request(bytes)
    case ATT_OP.READ_MULTIPLE_REQUEST:
      return decode_handles(bytes, op, 'read multiple request')
    case ATT_OP.WRITE_REQUEST:
    case ATT_OP.WRITE_COMMAND:
      return decode_handle_value(bytes, op, 'write command')
    case ATT_OP.WRITE_RESPONSE:
    case ATT_OP.EXECUTE_WRITE_RESPONSE:
    case ATT_OP.HANDLE_VALUE_CONFIRMATION:
      return decode_empty(bytes, op)
    case ATT_OP.PREPARE_WRITE_REQUEST:
    case ATT_OP.PREPARE_WRITE_RESPONSE:
      return decode_prepare_write(bytes, op)
    case ATT_OP.EXECUTE_WRITE_REQUEST:
      return decode_execute_write(bytes)
    case ATT_OP.HANDLE_VALUE_NOTIFICATION:
    case ATT_OP.HANDLE_VALUE_INDICATION:
      return decode_handle_value(bytes, op)
    case ATT_OP.SIGNED_WRITE_COMMAND:
      return decode_signed_write(bytes)
    default:
      return fail(`unknown opcode 0x${op.toString(16)}`)
  }
}
export const decode_pdu = (input) => {
  if (!(input instanceof Uint8Array)) return fail('expected a Uint8Array')
  if (input.length === 0) return incomplete('empty PDU')
  const decoded = decode_by_op(input, input[0])
  return failed(decoded) ? decoded : { ...decoded, raw: input.slice() }
}
const FIXED_LENGTHS = {
  [ATT_OP.ERROR_RESPONSE]: 5,
  [ATT_OP.EXCHANGE_MTU_REQUEST]: 3,
  [ATT_OP.EXCHANGE_MTU_RESPONSE]: 3,
  [ATT_OP.FIND_INFORMATION_REQUEST]: 5,
  [ATT_OP.READ_REQUEST]: 3,
  [ATT_OP.READ_BLOB_REQUEST]: 5,
  [ATT_OP.WRITE_RESPONSE]: 1,
  [ATT_OP.EXECUTE_WRITE_REQUEST]: 2,
  [ATT_OP.EXECUTE_WRITE_RESPONSE]: 1,
  [ATT_OP.HANDLE_VALUE_CONFIRMATION]: 1,
}
const VARIABLE_OPS = [
  ATT_OP.FIND_INFORMATION_RESPONSE,
  ATT_OP.FIND_BY_TYPE_VALUE_REQUEST,
  ATT_OP.FIND_BY_TYPE_VALUE_RESPONSE,
  ATT_OP.READ_BY_TYPE_REQUEST,
  ATT_OP.READ_BY_TYPE_RESPONSE,
  ATT_OP.READ_RESPONSE,
  ATT_OP.READ_BLOB_RESPONSE,
  ATT_OP.READ_MULTIPLE_REQUEST,
  ATT_OP.READ_MULTIPLE_RESPONSE,
  ATT_OP.READ_BY_GROUP_TYPE_REQUEST,
  ATT_OP.READ_BY_GROUP_TYPE_RESPONSE,
  ATT_OP.WRITE_REQUEST,
  ATT_OP.PREPARE_WRITE_REQUEST,
  ATT_OP.PREPARE_WRITE_RESPONSE,
  ATT_OP.HANDLE_VALUE_NOTIFICATION,
  ATT_OP.HANDLE_VALUE_INDICATION,
  ATT_OP.WRITE_COMMAND,
  ATT_OP.SIGNED_WRITE_COMMAND,
]
export const is_variable_op = (op) => VARIABLE_OPS.includes(op)
const prefix_length = (bytes, op) => {
  const fixed = FIXED_LENGTHS[op]
  if (fixed !== undefined) return bytes.length < fixed ? incomplete('truncated PDU') : fixed
  if (op === ATT_OP.FIND_INFORMATION_RESPONSE) {
    if (bytes.length < 2) return incomplete('truncated find information response')
    if (bytes[1] !== 0x01 && bytes[1] !== 0x02) return fail('invalid find information format')
    return (bytes.length - 2) % (bytes[1] === 0x01 ? 4 : 18) === 0
      ? bytes.length
      : incomplete('truncated find information entry')
  }
  if (op === ATT_OP.READ_BY_TYPE_RESPONSE || op === ATT_OP.READ_BY_GROUP_TYPE_RESPONSE) {
    if (bytes.length < 2) return incomplete('truncated paired response')
    const entry_size = bytes[1]
    if (entry_size < 3) return fail('invalid entry length')
    return (bytes.length - 2) % entry_size === 0 ? bytes.length : incomplete('truncated paired response entry')
  }
  if (op === ATT_OP.FIND_BY_TYPE_VALUE_RESPONSE) {
    return (bytes.length - 1) % 2 === 0 ? bytes.length : incomplete('truncated find by type value handle')
  }
  return bytes.length
}
export const decode_prefix = (input) => {
  if (!(input instanceof Uint8Array)) return fail('expected a Uint8Array')
  if (input.length === 0) return incomplete('empty PDU')
  const total = prefix_length(input, input[0])
  if (failed(total)) return total
  const pdu = decode_pdu(input.subarray(0, total))
  return failed(pdu) ? pdu : { pdu, length: total }
}
