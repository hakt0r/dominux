import { read_u16le } from '../att/bytes.js'
import { decode_uuid_bytes } from '../att/uuid.js'
import { ATT_OP } from '../att/constants.js'

const fail = (message) => new Error(`gatt: ${message}`)

const parse_uuid_tail = (value, offset) => {
  const size = value.length - offset
  if (size !== 2 && size !== 16) return fail('invalid UUID width')
  return decode_uuid_bytes(value, offset, size)
}

export const parse_services_response = (pdu) => {
  if (pdu === null || pdu.op !== ATT_OP.READ_BY_GROUP_TYPE_RESPONSE) return fail('not a service response')
  const services = []
  for (const entry of pdu.entries) {
    if (entry.value.length < 6) return fail('short service entry')
    const uuid = parse_uuid_tail(entry.value, 4)
    if (uuid instanceof Error) return uuid
    services.push({
      uuid,
      start_handle: read_u16le(entry.value, 0),
      end_handle: read_u16le(entry.value, 2),
    })
  }
  return services
}

export const parse_characteristics_response = (pdu) => {
  if (pdu === null || pdu.op !== ATT_OP.READ_BY_TYPE_RESPONSE) return fail('not a characteristic response')
  const characteristics = []
  for (const entry of pdu.entries) {
    if (entry.value.length < 5) return fail('short characteristic entry')
    const uuid = parse_uuid_tail(entry.value, 3)
    if (uuid instanceof Error) return uuid
    characteristics.push({
      uuid,
      properties: entry.value[0],
      value_handle: read_u16le(entry.value, 1),
      declaration_handle: entry.handle,
    })
  }
  return characteristics
}

export const parse_uuid_value = (value) => parse_uuid_tail(value, 0)
