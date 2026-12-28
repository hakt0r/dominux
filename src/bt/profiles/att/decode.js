import {
  ATT_ERROR_NAME, ATT_MTU_MAX, ATT_MTU_MIN, ATT_OP,
} from './constants.js'
import { read_u16le } from './bytes.js'
import { decode_uuid_bytes } from './uuid.js'

const fail = (message) => new Error(`att: ${message}`)

const incomplete = (message) => {
  const error = new Error(`att: ${message}`)
  error.incomplete = true
  return error
}

const need = (bytes, offset, count, what) =>
  offset + count <= bytes.length ? null : incomplete(`truncated ${what}`)

const exact = (bytes, size, what) =>
  bytes.length === size ? null : (bytes.length < size ? incomplete(`truncated ${what}`) : fail(`invalid ${what} length`))

const check_mtu = (mtu) =>
  mtu >= ATT_MTU_MIN && mtu <= ATT_MTU_MAX ? null : fail('MTU out of range')

const check_range = (start, end) => (start > end ? fail('invalid handle range') : null)

const decode_error = (bytes) => {
  const size = exact(bytes, 5, 'error response')
  if (size instanceof Error) return size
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
  const size = exact(bytes, 3, 'exchange MTU')
  if (size instanceof Error) return size
  const mtu = read_u16le(bytes, 1)
  const bad = check_mtu(mtu)
  return bad === null ? { op, mtu } : bad
}

const decode_range_request = (bytes, op, fields) => {
  const size = exact(bytes, fields, 'request')
  if (size instanceof Error) return size
  const start = read_u16le(bytes, 1)
  const end = read_u16le(bytes, 3)
  const bad = check_range(start, end)
  return bad === null ? { op, start_handle: start, end_handle: end } : bad
}

const decode_find_information_response = (bytes) => {
  const short = need(bytes, 0, 2, 'find information response')
  if (short instanceof Error) return short
  const format = bytes[1]
  if (format !== 0x01 && format !== 0x02) return fail('invalid find information format')
  const uuid_size = format === 0x01 ? 2 : 16
  const entry_size = 2 + uuid_size
  const body = bytes.length - 2
  if (body % entry_size !== 0) return incomplete('truncated find information entry')
  const entries = []
  for (let offset = 2; offset < bytes.length; offset += entry_size) {
    const handle = read_u16le(bytes, offset)
    const uuid = decode_uuid_bytes(bytes, offset + 2, uuid_size)
    if (uuid instanceof Error) return uuid
    entries.push({ handle, uuid })
  }
  return { op: ATT_OP.FIND_INFORMATION_RESPONSE, format, entries }
}

const decode_find_by_type_value_request = (bytes) => {
  if (bytes.length < 7) return incomplete('truncated find by type value request')
  const start = read_u16le(bytes, 1)
  const end = read_u16le(bytes, 3)
  const bad = check_range(start, end)
  if (bad instanceof Error) return bad
  const uuid = decode_uuid_bytes(bytes, 5, 2)
  if (uuid instanceof Error) return uuid
  return {
    op: ATT_OP.FIND_BY_TYPE_VALUE_REQUEST,
    start_handle: start,
    end_handle: end,
    uuid,
    value: bytes.slice(7),
  }
}

const decode_find_by_type_value_response = (bytes) => {
  const short = need(bytes, 0, 1, 'find by type value response')
  if (short instanceof Error) return short
  if ((bytes.length - 1) % 2 !== 0) return incomplete('truncated find by type value handle')
  const handles = []
  for (let offset = 1; offset < bytes.length; offset += 2) handles.push(read_u16le(bytes, offset))
  return { op: ATT_OP.FIND_BY_TYPE_VALUE_RESPONSE, handles }
}

const decode_uuids = (bytes, offset) => {
  const remaining = bytes.length - offset
  if (remaining === 16) {
    const uuid = decode_uuid_bytes(bytes, offset, 16)
    return uuid instanceof Error ? uuid : [uuid]
  }
  if (remaining < 2 || remaining % 2 !== 0) return incomplete('truncated read by type UUID')
  const list = []
  for (let at = offset; at < bytes.length; at += 2) {
    const uuid = decode_uuid_bytes(bytes, at, 2)
    if (uuid instanceof Error) return uuid
    list.push(uuid)
  }
  return list
}

const decode_read_by_type_request = (bytes) => {
  if (bytes.length < 7) return incomplete('truncated read by type request')
  const start = read_u16le(bytes, 1)
  const end = read_u16le(bytes, 3)
  const bad = check_range(start, end)
  if (bad instanceof Error) return bad
  const uuids = decode_uuids(bytes, 5)
  if (uuids instanceof Error) return uuids
  return { op: ATT_OP.READ_BY_TYPE_REQUEST, start_handle: start, end_handle: end, uuids }
}

const decode_paired_response = (bytes, op) => {
  if (bytes.length < 2) return incomplete('truncated paired response')
  const length = bytes[1]
  if (length < 3) return fail('invalid entry length')
  const body = bytes.length - 2
  if (body % length !== 0) return incomplete('truncated paired response entry')
  const entries = []
  for (let offset = 2; offset < bytes.length; offset += length) {
    entries.push({
      handle: read_u16le(bytes, offset),
      value: bytes.slice(offset + 2, offset + length),
    })
  }
  return { op, length, entries }
}

const decode_read_by_group_type_request = (bytes) => {
  if (bytes.length < 7) return incomplete('truncated read by group type request')
  const start = read_u16le(bytes, 1)
  const end = read_u16le(bytes, 3)
  const bad = check_range(start, end)
  if (bad instanceof Error) return bad
  if (bytes.length !== 7 && bytes.length !== 21) return fail('invalid group type UUID size')
  const size = bytes.length === 7 ? 2 : 16
  const uuid = decode_uuid_bytes(bytes, 5, size)
  if (uuid instanceof Error) return uuid
  return {
    op: ATT_OP.READ_BY_GROUP_TYPE_REQUEST,
    start_handle: start,
    end_handle: end,
    uuid,
  }
}

const decode_read_request = (bytes) => {
  const size = exact(bytes, 3, 'read request')
  if (size instanceof Error) return size
  return { op: ATT_OP.READ_REQUEST, handle: read_u16le(bytes, 1) }
}

const decode_read_blob_request = (bytes) => {
  const size = exact(bytes, 5, 'read blob request')
  if (size instanceof Error) return size
  return {
    op: ATT_OP.READ_BLOB_REQUEST,
    handle: read_u16le(bytes, 1),
    offset: read_u16le(bytes, 3),
  }
}

const decode_read_multiple_request = (bytes) => {
  if (bytes.length < 5) return incomplete('truncated read multiple request')
  if ((bytes.length - 1) % 2 !== 0) return incomplete('truncated read multiple handle')
  const handles = []
  for (let offset = 1; offset < bytes.length; offset += 2) handles.push(read_u16le(bytes, offset))
  return { op: ATT_OP.READ_MULTIPLE_REQUEST, handles }
}

const decode_value_response = (bytes, op) => {
  if (bytes.length < 2) return incomplete('truncated value response')
  return { op, value: bytes.slice(1) }
}

const decode_prepare_write = (bytes, op) => {
  if (bytes.length < 5) return incomplete('truncated prepare write')
  return {
    op,
    handle: read_u16le(bytes, 1),
    offset: read_u16le(bytes, 3),
    value: bytes.slice(5),
  }
}

const decode_handle_value = (bytes, op) => {
  if (bytes.length < 3) return incomplete('truncated handle value')
  return { op, handle: read_u16le(bytes, 1), value: bytes.slice(3) }
}

const decode_write_command = (bytes, op) => {
  if (bytes.length < 3) return incomplete('truncated write command')
  return { op, handle: read_u16le(bytes, 1), value: bytes.slice(3) }
}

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

const decode_by_op = (bytes, op) => {
  switch (op) {
    case ATT_OP.ERROR_RESPONSE:
      return decode_error(bytes)
    case ATT_OP.EXCHANGE_MTU_REQUEST:
    case ATT_OP.EXCHANGE_MTU_RESPONSE:
      return decode_exchange(bytes, op)
    case ATT_OP.FIND_INFORMATION_REQUEST:
      return decode_range_request(bytes, op, 5)
    case ATT_OP.FIND_INFORMATION_RESPONSE:
      return decode_find_information_response(bytes)
    case ATT_OP.FIND_BY_TYPE_VALUE_REQUEST:
      return decode_find_by_type_value_request(bytes)
    case ATT_OP.FIND_BY_TYPE_VALUE_RESPONSE:
      return decode_find_by_type_value_response(bytes)
    case ATT_OP.READ_BY_TYPE_REQUEST:
      return decode_read_by_type_request(bytes)
    case ATT_OP.READ_BY_TYPE_RESPONSE:
      return decode_paired_response(bytes, op)
    case ATT_OP.READ_BY_GROUP_TYPE_REQUEST:
      return decode_read_by_group_type_request(bytes)
    case ATT_OP.READ_BY_GROUP_TYPE_RESPONSE:
      return decode_paired_response(bytes, op)
    case ATT_OP.READ_REQUEST:
      return decode_read_request(bytes)
    case ATT_OP.READ_RESPONSE:
    case ATT_OP.READ_BLOB_RESPONSE:
    case ATT_OP.READ_MULTIPLE_RESPONSE:
      return decode_value_response(bytes, op)
    case ATT_OP.READ_BLOB_REQUEST:
      return decode_read_blob_request(bytes)
    case ATT_OP.READ_MULTIPLE_REQUEST:
      return decode_read_multiple_request(bytes)
    case ATT_OP.WRITE_REQUEST:
      return decode_write_command(bytes, op)
    case ATT_OP.WRITE_RESPONSE:
    case ATT_OP.EXECUTE_WRITE_RESPONSE:
    case ATT_OP.HANDLE_VALUE_CONFIRMATION: {
      const size = exact(bytes, 1, 'empty response')
      return size instanceof Error ? size : { op }
    }
    case ATT_OP.PREPARE_WRITE_REQUEST:
    case ATT_OP.PREPARE_WRITE_RESPONSE:
      return decode_prepare_write(bytes, op)
    case ATT_OP.EXECUTE_WRITE_REQUEST: {
      const size = exact(bytes, 2, 'execute write request')
      if (size instanceof Error) return size
      if (bytes[1] !== 0 && bytes[1] !== 1) return fail('invalid execute write flags')
      return { op, flags: bytes[1] }
    }
    case ATT_OP.HANDLE_VALUE_NOTIFICATION:
    case ATT_OP.HANDLE_VALUE_INDICATION:
      return decode_handle_value(bytes, op)
    case ATT_OP.WRITE_COMMAND:
      return decode_write_command(bytes, op)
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
  if (decoded instanceof Error) return decoded
  return { ...decoded, raw: input.slice() }
}

const FIXED_LENGTHS = Object.freeze({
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
})

const VARIABLE_OPS = Object.freeze([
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
])

export const is_variable_op = (op) => VARIABLE_OPS.includes(op)

const prefix_length = (bytes, op) => {
  const fixed = FIXED_LENGTHS[op]
  if (fixed !== undefined) {
    return bytes.length < fixed ? incomplete('truncated PDU') : fixed
  }
  if (op === ATT_OP.FIND_INFORMATION_RESPONSE) {
    if (bytes.length < 2) return incomplete('truncated find information response')
    if (bytes[1] !== 0x01 && bytes[1] !== 0x02) return fail('invalid find information format')
    const entry_size = bytes[1] === 0x01 ? 4 : 18
    return (bytes.length - 2) % entry_size === 0 ? bytes.length : incomplete('truncated find information entry')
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
  const op = input[0]
  const total = prefix_length(input, op)
  if (total instanceof Error) return total
  const pdu = decode_pdu(input.subarray(0, total))
  if (pdu instanceof Error) return pdu
  return { pdu, length: total }
}
