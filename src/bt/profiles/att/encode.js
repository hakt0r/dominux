import {
  ATT_MTU_MAX, ATT_MTU_MIN, ATT_OP,
} from './constants.js'
import {
  as_bytes, check_handle, check_u16, concat, u16le,
} from './bytes.js'
import { encode_uuid, encode_uuid_width } from './uuid.js'

const fail = (message) => new Error(`att: ${message}`)

const assemble = (parts) => {
  for (const part of parts) if (part instanceof Error) return part
  return concat(parts)
}

const checked_u16 = (value, name) => {
  const failure = check_u16(value, name)
  return failure instanceof Error ? failure : u16le(value)
}

const checked_handle = (value) => {
  const failure = check_handle(value)
  return failure instanceof Error ? failure : u16le(value)
}

const bytes_or_error = (value, name) => {
  const bytes = as_bytes(value)
  return bytes === null ? fail(`${name} must be bytes`) : bytes
}

const checked_mtu = (mtu) => {
  if (!Number.isInteger(mtu) || mtu < ATT_MTU_MIN || mtu > ATT_MTU_MAX) {
    return fail('MTU out of range')
  }
  return null
}

const checked_offset = (offset) => {
  if (!Number.isInteger(offset) || offset < 0 || offset > 0xffff) return fail('offset out of range')
  return null
}

const uuid_list = (uuids) => {
  const list = Array.isArray(uuids) ? uuids : [uuids]
  if (list.length === 0) return fail('at least one UUID is required')
  return list.map((uuid) => encode_uuid(uuid))
}

export const encode_error_response = (request_op, handle, error) => {
  if (!Number.isInteger(request_op) || request_op < 0 || request_op > 0xff) return fail('request op out of range')
  if (!Number.isInteger(error) || error < 0 || error > 0xff) return fail('error code out of range')
  return assemble([Uint8Array.of(ATT_OP.ERROR_RESPONSE, request_op), checked_handle(handle), Uint8Array.of(error)])
}

export const encode_exchange_mtu_request = (mtu) => {
  const bad = checked_mtu(mtu)
  return bad instanceof Error ? bad : assemble([Uint8Array.of(ATT_OP.EXCHANGE_MTU_REQUEST), checked_u16(mtu, 'mtu')])
}

export const encode_exchange_mtu_response = (mtu) => {
  const bad = checked_mtu(mtu)
  return bad instanceof Error ? bad : assemble([Uint8Array.of(ATT_OP.EXCHANGE_MTU_RESPONSE), checked_u16(mtu, 'mtu')])
}

export const encode_find_information_request = (start, end) =>
  assemble([
    Uint8Array.of(ATT_OP.FIND_INFORMATION_REQUEST),
    checked_handle(start),
    checked_handle(end),
  ])

export const encode_find_information_response = (entries) => {
  if (!Array.isArray(entries)) return fail('entries must be an array')
  const widths = entries.map((entry) => {
    const uuid = encode_uuid(entry?.uuid)
    return uuid instanceof Error ? uuid : uuid.length
  })
  const bad = widths.find((width) => width instanceof Error)
  if (bad instanceof Error) return bad
  const width = widths.includes(16) ? 16 : 2
  const parts = [Uint8Array.of(ATT_OP.FIND_INFORMATION_RESPONSE, width === 16 ? 0x02 : 0x01)]
  for (const entry of entries) {
    const handle = checked_handle(entry?.handle)
    const uuid = encode_uuid_width(entry?.uuid, width)
    if (handle instanceof Error) return handle
    if (uuid instanceof Error) return uuid
    parts.push(handle, uuid)
  }
  return assemble(parts)
}

export const encode_find_by_type_value_request = (start, end, type_uuid, value) => {
  const bytes = bytes_or_error(value, 'value')
  if (bytes instanceof Error) return bytes
  const type = encode_uuid_width(type_uuid, 2)
  if (type instanceof Error) return type
  return assemble([
    Uint8Array.of(ATT_OP.FIND_BY_TYPE_VALUE_REQUEST),
    checked_handle(start),
    checked_handle(end),
    type,
    bytes,
  ])
}

export const encode_find_by_type_value_response = (handles) => {
  if (!Array.isArray(handles)) return fail('handles must be an array')
  return assemble([Uint8Array.of(ATT_OP.FIND_BY_TYPE_VALUE_RESPONSE), ...handles.map(checked_handle)])
}

export const encode_read_by_type_request = (start, end, uuids) => {
  const list = uuid_list(uuids)
  if (list instanceof Error) return list
  return assemble([
    Uint8Array.of(ATT_OP.READ_BY_TYPE_REQUEST),
    checked_handle(start),
    checked_handle(end),
    ...list,
  ])
}

const encode_paired_response = (op, length, entries) => {
  if (!Number.isInteger(length) || length < 3 || length > 0xff) return fail('entry length out of range')
  if (!Array.isArray(entries)) return fail('entries must be an array')
  const parts = [Uint8Array.of(op, length)]
  for (const entry of entries) {
    const handle = checked_handle(entry?.handle)
    const value = bytes_or_error(entry?.value, 'entry value')
    if (handle instanceof Error) return handle
    if (value instanceof Error) return value
    if (value.length !== length - 2) return fail('entry value length mismatch')
    parts.push(handle, value)
  }
  return assemble(parts)
}

export const encode_read_by_type_response = (length, entries) =>
  encode_paired_response(ATT_OP.READ_BY_TYPE_RESPONSE, length, entries)

export const encode_read_by_group_type_request = (start, end, group_uuid) =>
  assemble([
    Uint8Array.of(ATT_OP.READ_BY_GROUP_TYPE_REQUEST),
    checked_handle(start),
    checked_handle(end),
    encode_uuid(group_uuid),
  ])

export const encode_read_by_group_type_response = (length, entries) =>
  encode_paired_response(ATT_OP.READ_BY_GROUP_TYPE_RESPONSE, length, entries)

export const encode_read_request = (handle) =>
  assemble([Uint8Array.of(ATT_OP.READ_REQUEST), checked_handle(handle)])

export const encode_read_response = (value) => {
  const bytes = bytes_or_error(value, 'value')
  return bytes instanceof Error ? bytes : assemble([Uint8Array.of(ATT_OP.READ_RESPONSE), bytes])
}

export const encode_read_blob_request = (handle, offset) => {
  const bad = checked_offset(offset)
  if (bad instanceof Error) return bad
  return assemble([
    Uint8Array.of(ATT_OP.READ_BLOB_REQUEST),
    checked_handle(handle),
    checked_u16(offset, 'offset'),
  ])
}

export const encode_read_blob_response = (value) => {
  const bytes = bytes_or_error(value, 'value')
  return bytes instanceof Error ? bytes : assemble([Uint8Array.of(ATT_OP.READ_BLOB_RESPONSE), bytes])
}

export const encode_read_multiple_request = (handles) => {
  if (!Array.isArray(handles) || handles.length < 2) return fail('at least two handles are required')
  return assemble([Uint8Array.of(ATT_OP.READ_MULTIPLE_REQUEST), ...handles.map(checked_handle)])
}

export const encode_read_multiple_response = (value) => {
  const bytes = bytes_or_error(value, 'value')
  return bytes instanceof Error ? bytes : assemble([Uint8Array.of(ATT_OP.READ_MULTIPLE_RESPONSE), bytes])
}

export const encode_write_request = (handle, value) => {
  const bytes = bytes_or_error(value, 'value')
  return bytes instanceof Error ? bytes : assemble([Uint8Array.of(ATT_OP.WRITE_REQUEST), checked_handle(handle), bytes])
}

export const encode_write_response = () => Uint8Array.of(ATT_OP.WRITE_RESPONSE)

export const encode_prepare_write_request = (handle, offset, value) => {
  const bad = checked_offset(offset)
  if (bad instanceof Error) return bad
  const bytes = bytes_or_error(value, 'value')
  if (bytes instanceof Error) return bytes
  return assemble([
    Uint8Array.of(ATT_OP.PREPARE_WRITE_REQUEST),
    checked_handle(handle),
    checked_u16(offset, 'offset'),
    bytes,
  ])
}

export const encode_prepare_write_response = (handle, offset, value) => {
  const bad = checked_offset(offset)
  if (bad instanceof Error) return bad
  const bytes = bytes_or_error(value, 'value')
  if (bytes instanceof Error) return bytes
  return assemble([
    Uint8Array.of(ATT_OP.PREPARE_WRITE_RESPONSE),
    checked_handle(handle),
    checked_u16(offset, 'offset'),
    bytes,
  ])
}

export const encode_execute_write_request = (flags) => {
  if (!Number.isInteger(flags) || flags < 0 || flags > 1) return fail('execute flags out of range')
  return Uint8Array.of(ATT_OP.EXECUTE_WRITE_REQUEST, flags)
}

export const encode_execute_write_response = () => Uint8Array.of(ATT_OP.EXECUTE_WRITE_RESPONSE)

export const encode_write_command = (handle, value) => {
  const bytes = bytes_or_error(value, 'value')
  return bytes instanceof Error ? bytes : assemble([Uint8Array.of(ATT_OP.WRITE_COMMAND), checked_handle(handle), bytes])
}

export const encode_signed_write_command = (handle, value, signature) => {
  const bytes = bytes_or_error(value, 'value')
  if (bytes instanceof Error) return bytes
  const sig = as_bytes(signature)
  if (sig === null || sig.length !== 12) return fail('signature must be 12 bytes')
  return assemble([
    Uint8Array.of(ATT_OP.SIGNED_WRITE_COMMAND),
    checked_handle(handle),
    bytes,
    sig,
  ])
}

export const encode_handle_value_notification = (handle, value) => {
  const bytes = bytes_or_error(value, 'value')
  return bytes instanceof Error ? bytes : assemble([
    Uint8Array.of(ATT_OP.HANDLE_VALUE_NOTIFICATION),
    checked_handle(handle),
    bytes,
  ])
}

export const encode_handle_value_indication = (handle, value) => {
  const bytes = bytes_or_error(value, 'value')
  return bytes instanceof Error ? bytes : assemble([
    Uint8Array.of(ATT_OP.HANDLE_VALUE_INDICATION),
    checked_handle(handle),
    bytes,
  ])
}

export const encode_handle_value_confirmation = () => Uint8Array.of(ATT_OP.HANDLE_VALUE_CONFIRMATION)
