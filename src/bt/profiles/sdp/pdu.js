import {
  SDP_ERROR_NAME, SDP_PDU,
} from './constants.js'
import {
  encode_attribute_id_list, encode_element, normalize_uuid, sdp_sequence, sdp_uuid,
} from './codec.js'

export const SDP_HEADER_SIZE = 5
export const SDP_MAX_PDU_SIZE = 0xffff + SDP_HEADER_SIZE
export const SDP_MAX_CONTINUATION = 16
export const SDP_MAX_ATTRIBUTE_BYTES = 0xffff

const EMPTY = new Uint8Array(0)

const concat = (parts) => {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

const u16be = (value) => Uint8Array.of((value >>> 8) & 0xff, value & 0xff)
const u32be = (value) => Uint8Array.of(
  (value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff,
)
const read_u16be = (bytes, offset) => (bytes[offset] << 8) | bytes[offset + 1]
const read_u32be = (bytes, offset) =>
  (((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0)

const check_u16 = (value, name) => {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) throw new RangeError(`sdp: ${name} out of range`)
  return value
}

const check_u32 = (value, name) => {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) throw new RangeError(`sdp: ${name} out of range`)
  return value
}

const as_bytes = (value) => {
  if (value === undefined || value === null) return EMPTY
  if (value instanceof Uint8Array) return value
  if (Array.isArray(value)) return Uint8Array.from(value)
  throw new TypeError('sdp: expected bytes')
}

export const encode_header = ({ pdu, tid, length }) => {
  if (!Number.isInteger(pdu) || pdu < 1 || pdu > 7) throw new RangeError('sdp: invalid PDU id')
  check_u16(tid, 'transaction id')
  check_u16(length, 'parameter length')
  return concat([Uint8Array.of(pdu), u16be(tid), u16be(length)])
}

export const decode_header = (bytes) => {
  if (!(bytes instanceof Uint8Array)) return new Error('sdp: expected a Uint8Array')
  if (bytes.length < SDP_HEADER_SIZE) return new Error('sdp: truncated header')
  return {
    pdu: bytes[0],
    tid: read_u16be(bytes, 1),
    length: read_u16be(bytes, 3),
  }
}

export const encode_pdu = ({ pdu, tid, params = EMPTY }) => {
  const body = as_bytes(params)
  if (body.length > 0xffff) throw new RangeError('sdp: parameters too long')
  return concat([encode_header({ pdu, tid, length: body.length }), body])
}

export const decode_pdu = (bytes) => {
  if (!(bytes instanceof Uint8Array)) return new Error('sdp: expected a Uint8Array')
  const header = decode_header(bytes)
  if (header instanceof Error) return header
  const total = SDP_HEADER_SIZE + header.length
  if (bytes.length !== total) return new Error(`sdp: frame length ${bytes.length}, expected ${total}`)
  return {
    pdu: header.pdu,
    tid: header.tid,
    length: header.length,
    params: bytes.slice(SDP_HEADER_SIZE, total),
  }
}

export const create_pdu_accumulator = ({ max_length = 0xffff } = {}) => {
  let pending = EMPTY

  const take = () => {
    const frames = []
    let offset = 0
    while (pending.length - offset >= SDP_HEADER_SIZE) {
      const pdu = pending[offset]
      const tid = read_u16be(pending, offset + 1)
      const length = read_u16be(pending, offset + 3)
      if (length > max_length) {
        pending = EMPTY
        return new Error(`sdp: parameter length ${length} exceeds ${max_length}`)
      }
      const end = offset + SDP_HEADER_SIZE + length
      if (pending.length < end) break
      frames.push({
        pdu,
        tid,
        length,
        params: pending.slice(offset + SDP_HEADER_SIZE, end),
      })
      offset = end
    }
    pending = offset === pending.length ? EMPTY : pending.slice(offset)
    return frames
  }

  const push = (chunk) => {
    if (!(chunk instanceof Uint8Array)) return new Error('sdp: chunk must be a Uint8Array')
    if (chunk.length === 0) return []
    const merged = new Uint8Array(pending.length + chunk.length)
    merged.set(pending, 0)
    merged.set(chunk, pending.length)
    pending = merged
    return take()
  }

  return {
    push,
    reset: () => {
      pending = EMPTY
    },
    get pending() {
      return pending.length
    },
  }
}

export const encode_continuation = (state = EMPTY) => {
  const bytes = as_bytes(state)
  if (bytes.length > SDP_MAX_CONTINUATION) throw new RangeError('sdp: continuation state too long')
  return concat([Uint8Array.of(bytes.length), bytes])
}

export const decode_continuation = (bytes, offset = 0) => {
  if (!(bytes instanceof Uint8Array) || offset < 0 || offset >= bytes.length) {
    return new Error('sdp: truncated continuation state')
  }
  const length = bytes[offset]
  if (length > SDP_MAX_CONTINUATION) return new Error('sdp: continuation state exceeds 16 bytes')
  const end = offset + 1 + length
  if (end > bytes.length) return new Error('sdp: truncated continuation state')
  return { state: bytes.slice(offset + 1, end), next: end }
}

const uuid_items = (uuids) => {
  if (!Array.isArray(uuids) || uuids.length === 0) throw new RangeError('sdp: service search pattern needs UUIDs')
  return uuids.map((uuid) => {
    if (normalize_uuid(uuid) === null) throw new RangeError('sdp: invalid UUID')
    return sdp_uuid(uuid)
  })
}

const service_search_params = ({ uuids, max_records = 256, continuation = EMPTY }) => concat([
  encode_element(sdp_sequence(uuid_items(uuids))),
  u16be(check_u16(max_records, 'maximum service record count')),
  encode_continuation(continuation),
])

const attribute_params = ({ attribute_ids, max_bytes = 1024, continuation = EMPTY }) => concat([
  encode_attribute_id_list(attribute_ids ?? [{ start: 0x0000, end: 0xffff }]),
  u16be(check_u16(max_bytes, 'maximum attribute byte count')),
  encode_continuation(continuation),
])

export const service_search_request = ({ tid, uuids, max_records = 256, continuation = EMPTY }) =>
  encode_pdu({
    pdu: SDP_PDU.SERVICE_SEARCH_REQUEST,
    tid: check_u16(tid, 'transaction id'),
    params: service_search_params({ uuids, max_records, continuation }),
  })

export const service_attribute_request = ({
  tid, handle, attribute_ids, max_bytes = 1024, continuation = EMPTY,
}) => {
  const head = u32be(check_u32(handle, 'service record handle'))
  const tail = concat([
    u16be(check_u16(max_bytes, 'maximum attribute byte count')),
    encode_attribute_id_list(attribute_ids ?? [{ start: 0x0000, end: 0xffff }]),
    encode_continuation(continuation),
  ])
  return encode_pdu({
    pdu: SDP_PDU.SERVICE_ATTRIBUTE_REQUEST,
    tid: check_u16(tid, 'transaction id'),
    params: concat([head, tail]),
  })
}

export const service_search_attribute_request = ({
  tid, uuids, attribute_ids, max_bytes = 1024, continuation = EMPTY,
}) => encode_pdu({
  pdu: SDP_PDU.SERVICE_SEARCH_ATTRIBUTE_REQUEST,
  tid: check_u16(tid, 'transaction id'),
  params: concat([
    encode_element(sdp_sequence(uuid_items(uuids))),
    attribute_params({ attribute_ids, max_bytes, continuation }),
  ]),
})

export const parse_error_response = (params) => {
  if (!(params instanceof Uint8Array) || params.length < 2) return new Error('sdp: truncated error response')
  const code = read_u16be(params, 0)
  return {
    code,
    name: SDP_ERROR_NAME[code] ?? 'Unknown',
    info: params.slice(2),
  }
}

export const parse_service_search_response = (params) => {
  if (!(params instanceof Uint8Array) || params.length < 5) return new Error('sdp: truncated service search response')
  const total = read_u16be(params, 0)
  const current = read_u16be(params, 2)
  if (current > total) return new Error('sdp: current record count exceeds total')
  const list_end = 4 + current * 4
  if (list_end + 1 > params.length) return new Error('sdp: truncated service record handles')
  const handles = []
  for (let index = 0; index < current; index += 1) {
    handles.push(read_u32be(params, 4 + index * 4))
  }
  const continuation = decode_continuation(params, list_end)
  if (continuation instanceof Error) return continuation
  if (continuation.next !== params.length) return new Error('sdp: trailing bytes in service search response')
  return { total, current, handles, continuation: continuation.state }
}

const parse_attribute_bytes_response = (params, name) => {
  if (!(params instanceof Uint8Array) || params.length < 3) return new Error(`sdp: truncated ${name}`)
  const count = read_u16be(params, 0)
  const end = 2 + count
  if (end + 1 > params.length) return new Error(`sdp: truncated ${name} attributes`)
  const continuation = decode_continuation(params, end)
  if (continuation instanceof Error) return continuation
  if (continuation.next !== params.length) return new Error(`sdp: trailing bytes in ${name}`)
  return {
    bytes: params.slice(2, end),
    continuation: continuation.state,
  }
}

export const parse_service_attribute_response = (params) => {
  const parsed = parse_attribute_bytes_response(params, 'service attribute response')
  if (parsed instanceof Error) return parsed
  return { attribute_bytes: parsed.bytes, continuation: parsed.continuation }
}

export const parse_service_search_attribute_response = (params) => {
  const parsed = parse_attribute_bytes_response(params, 'service search attribute response')
  if (parsed instanceof Error) return parsed
  return { attribute_lists: parsed.bytes, continuation: parsed.continuation }
}

export const is_empty_continuation = (state) => state === undefined || state === null || state.length === 0
