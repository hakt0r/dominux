import { SDP_PDU } from './constants.js'
import { decode_attribute_list, decode_attribute_lists } from './codec.js'
import {
  decode_pdu, is_empty_continuation, parse_error_response, parse_service_attribute_response,
  parse_service_search_attribute_response, parse_service_search_response, service_attribute_request,
  service_search_attribute_request, service_search_request,
} from './pdu.js'

const EMPTY = new Uint8Array(0)
const the_error = (error) => error

const concat_bytes = (parts) => {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

const server_error = (parsed) => {
  const error = new Error(`sdp: server error ${parsed.name} (0x${parsed.code.toString(16).padStart(4, '0')})`)
  error.name = `Sdp.${parsed.name}`
  error.code = parsed.code
  error.info = parsed.info
  return error
}

export const create_sdp_client = ({
  exchange,
  max_continuations = 16,
  max_records = 256,
  attribute_ids = [{ start: 0x0000, end: 0xffff }],
  max_bytes = 1024,
} = {}) => {
  let next_tid = 0

  const allocate_tid = () => {
    next_tid = next_tid >= 0xffff ? 1 : next_tid + 1
    return next_tid
  }

  const transact = async (tid, frame, expected_pdu) => {
    if (typeof exchange !== 'function') return new Error('sdp: no exchange configured')
    const raw = await Promise.resolve().then(() => exchange(frame)).catch(the_error)
    if (raw instanceof Error) return raw
    const reply = decode_pdu(raw)
    if (reply instanceof Error) return reply
    if (reply.tid !== tid) return new Error(`sdp: transaction id mismatch ${reply.tid} != ${tid}`)
    if (reply.pdu === SDP_PDU.ERROR_RESPONSE) return server_error(parse_error_response(reply.params))
    if (reply.pdu !== expected_pdu) return new Error(`sdp: unexpected PDU 0x${reply.pdu.toString(16)}`)
    return reply
  }

  const service_search = async ({ uuids, max_records: limit = max_records } = {}) => {
    const handles = []
    let total = 0
    let continuation = EMPTY
    for (let page = 0; page <= max_continuations; page += 1) {
      const tid = allocate_tid()
      const frame = service_search_request({ tid, uuids, max_records: limit, continuation })
      const reply = await transact(tid, frame, SDP_PDU.SERVICE_SEARCH_RESPONSE)
      if (reply instanceof Error) return reply
      const parsed = parse_service_search_response(reply.params)
      if (parsed instanceof Error) return parsed
      total = parsed.total
      handles.push(...parsed.handles)
      continuation = parsed.continuation
      if (is_empty_continuation(continuation)) return { total, handles }
    }
    return new Error('sdp: too many continuation responses')
  }

  const get_attributes_raw = async ({ handle, attribute_ids: ids = attribute_ids, max_bytes: cap = max_bytes } = {}) => {
    const chunks = []
    let continuation = EMPTY
    for (let page = 0; page <= max_continuations; page += 1) {
      const tid = allocate_tid()
      const frame = service_attribute_request({ tid, handle, attribute_ids: ids, max_bytes: cap, continuation })
      const reply = await transact(tid, frame, SDP_PDU.SERVICE_ATTRIBUTE_RESPONSE)
      if (reply instanceof Error) return reply
      const parsed = parse_service_attribute_response(reply.params)
      if (parsed instanceof Error) return parsed
      chunks.push(parsed.attribute_bytes)
      continuation = parsed.continuation
      if (is_empty_continuation(continuation)) return concat_bytes(chunks)
    }
    return new Error('sdp: too many continuation responses')
  }

  const get_attributes = async (options = {}) => {
    const raw = await get_attributes_raw(options)
    if (raw instanceof Error) return raw
    return decode_attribute_list(raw)
  }

  const search_attributes_raw = async ({ uuids, attribute_ids: ids = attribute_ids, max_bytes: cap = max_bytes } = {}) => {
    const chunks = []
    let continuation = EMPTY
    for (let page = 0; page <= max_continuations; page += 1) {
      const tid = allocate_tid()
      const frame = service_search_attribute_request({ tid, uuids, attribute_ids: ids, max_bytes: cap, continuation })
      const reply = await transact(tid, frame, SDP_PDU.SERVICE_SEARCH_ATTRIBUTE_RESPONSE)
      if (reply instanceof Error) return reply
      const parsed = parse_service_search_attribute_response(reply.params)
      if (parsed instanceof Error) return parsed
      chunks.push(parsed.attribute_lists)
      continuation = parsed.continuation
      if (is_empty_continuation(continuation)) return concat_bytes(chunks)
    }
    return new Error('sdp: too many continuation responses')
  }

  const search_attributes = async (options = {}) => {
    const raw = await search_attributes_raw(options)
    if (raw instanceof Error) return raw
    return decode_attribute_lists(raw)
  }

  const get_record = async (uuid, options = {}) => {
    const records = await search_attributes({ ...options, uuids: [uuid] })
    if (records instanceof Error) return records
    if (records.length === 0) return new Error(`sdp: no service record for ${uuid}`)
    return records[0]
  }

  return {
    service_search,
    service_attributes: get_attributes,
    get_attributes,
    get_attributes_raw,
    search_attributes,
    search_attributes_raw,
    service_search_attributes: search_attributes,
    get_record,
  }
}

