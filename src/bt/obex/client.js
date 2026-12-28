import { OBEX_DEFAULT_PACKET_SIZE, OBEX_HEADER, OBEX_OP, OBEX_RESPONSE, OBEX_SETPATH } from './constants.js'
import { decode_packet, encode_request, header_value, is_success_response, response_error } from './packet.js'

const EMPTY = new Uint8Array(0)
const the_error = (error) => error
const HEADER_OVERHEAD = 64
const MAX_CHUNKS = 64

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

const as_bytes = (value) => {
  if (value instanceof Uint8Array) return value
  if (Array.isArray(value)) return Uint8Array.from(value)
  if (typeof value === 'string') return new TextEncoder().encode(value)
  return EMPTY
}

const body_of = (packet) =>
  header_value(packet, OBEX_HEADER.BODY) ?? header_value(packet, OBEX_HEADER.END_OF_BODY) ?? EMPTY

export const create_obex_client = ({
  exchange,
  max_packet_size = OBEX_DEFAULT_PACKET_SIZE,
  chunk_overhead = HEADER_OVERHEAD,
} = {}) => {
  const state = { connection_id: null, connected: false, max_packet_size }

  const transact = async (frame, options = {}) => {
    if (typeof exchange !== 'function') return new Error('obex: no exchange configured')
    const raw = await Promise.resolve().then(() => exchange(frame)).catch(the_error)
    if (raw instanceof Error) return raw
    return decode_packet(raw, { response: true, ...options })
  }

  const connect = async ({ target = null, who = null, headers = [], version = 0x10 } = {}) => {
    const all = []
    if (Array.isArray(headers)) all.push(...headers)
    if (target !== null) all.push({ id: OBEX_HEADER.TARGET, value: as_bytes(target) })
    if (who !== null) all.push({ id: OBEX_HEADER.WHO, value: as_bytes(who) })
    const frame = encode_request({
      opcode: OBEX_OP.CONNECT, final: true, version, max_packet_size: state.max_packet_size, headers: all,
    })
    const reply = await transact(frame, { connect: true })
    if (reply instanceof Error) return reply
    if (!is_success_response(reply.code)) return response_error(reply.code)
    state.connection_id = header_value(reply, OBEX_HEADER.CONNECTION_ID)
    state.connected = true
    if (reply.max_packet_size !== null) state.max_packet_size = Math.min(state.max_packet_size, reply.max_packet_size || state.max_packet_size)
    return { code: reply.code, headers: reply.headers, max_packet_size: reply.max_packet_size, connection_id: state.connection_id }
  }

  const setpath = async ({ name = null, flags = OBEX_SETPATH.NOCREATE } = {}) => {
    const headers = name === null ? [] : [{ id: OBEX_HEADER.NAME, value: String(name) }]
    const frame = encode_request({ opcode: OBEX_OP.SETPATH, final: true, flags, headers })
    const reply = await transact(frame)
    if (reply instanceof Error) return reply
    if (!is_success_response(reply.code)) return response_error(reply.code)
    return null
  }

  const connection_headers = () => {
    const headers = []
    if (state.connection_id !== null) headers.push({ id: OBEX_HEADER.CONNECTION_ID, value: state.connection_id })
    return headers
  }

  const chunk_size = () => Math.max(16, state.max_packet_size - chunk_overhead)

  const put = async ({ name = null, type = null, body = EMPTY, length = null, connection_id = null, headers: extra = [] } = {}) => {
    const data = as_bytes(body)
    const size = length ?? data.length
    const limit = chunk_size()
    const chunks = data.length === 0 ? [EMPTY] : []
    for (let offset = 0; offset < data.length; offset += limit) chunks.push(data.subarray(offset, offset + limit))
    const id = connection_id ?? state.connection_id
    for (const [index, chunk] of chunks.entries()) {
      const last = index === chunks.length - 1
      const headers = []
      if (index === 0) {
        if (name !== null) headers.push({ id: OBEX_HEADER.NAME, value: String(name) })
        if (type !== null) headers.push({ id: OBEX_HEADER.TYPE, value: String(type) })
        headers.push({ id: OBEX_HEADER.LENGTH, value: size >>> 0 })
        if (Array.isArray(extra)) headers.push(...extra)
      }
      if (id !== null) headers.push({ id: OBEX_HEADER.CONNECTION_ID, value: id })
      if (chunk.length > 0) headers.push({ id: last ? OBEX_HEADER.END_OF_BODY : OBEX_HEADER.BODY, value: chunk })
      const frame = encode_request({ opcode: OBEX_OP.PUT, final: last, headers })
      const reply = await transact(frame)
      if (reply instanceof Error) return reply
      if (!last && reply.code !== OBEX_RESPONSE.CONTINUE) return response_error(reply.code)
      if (last && !is_success_response(reply.code)) return response_error(reply.code)
    }
    return { size, chunks: chunks.length, connection_id: id }
  }

  const get = async ({ name = null, type = null, connection_id = null } = {}) => {
    const id = connection_id ?? state.connection_id
    const parts = []
    for (let page = 0; page < MAX_CHUNKS; page += 1) {
      const headers = page === 0 ? [] : []
      if (page === 0 && name !== null) headers.push({ id: OBEX_HEADER.NAME, value: String(name) })
      if (page === 0 && type !== null) headers.push({ id: OBEX_HEADER.TYPE, value: String(type) })
      if (id !== null) headers.push({ id: OBEX_HEADER.CONNECTION_ID, value: id })
      const frame = encode_request({ opcode: OBEX_OP.GET, final: true, headers })
      const reply = await transact(frame)
      if (reply instanceof Error) return reply
      if (reply.code === OBEX_RESPONSE.CONTINUE) {
        parts.push(body_of(reply))
        if (reply.headers.has(OBEX_HEADER.CONNECTION_ID)) state.connection_id = header_value(reply, OBEX_HEADER.CONNECTION_ID)
        continue
      }
      if (!is_success_response(reply.code)) return response_error(reply.code)
      parts.push(body_of(reply))
      return {
        body: concat(parts),
        length: header_value(reply, OBEX_HEADER.LENGTH),
        connection_id: id,
      }
    }
    return new Error('obex: too many continuation responses')
  }

  const disconnect = async () => {
    const frame = encode_request({
      opcode: OBEX_OP.DISCONNECT, final: true, headers: connection_headers(),
    })
    const reply = await transact(frame)
    state.connected = false
    if (reply instanceof Error) return reply
    if (!is_success_response(reply.code)) return response_error(reply.code)
    return null
  }

  return {
    connect,
    setpath,
    put,
    get,
    disconnect,
    connected: () => state.connected,
    connection_id: () => state.connection_id,
    max_packet_size: () => state.max_packet_size,
  }
}
