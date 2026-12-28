// wire — PipeWire native message framing (protocol version 3 and legacy v0).

export const HDR_SIZE_V0 = 8
export const HDR_SIZE = 16
export const MAX_PAYLOAD = 0xffffff
export const MAX_FDS = 64
export const PROTOCOL_VERSION = 3
export const ASYNC_SEQ_MASK = 0x7fffffff

const ok = (value, next) => ({ ok: true, value, next })
const partial = () => ({ ok: false, partial: true })
const failure = (message) => ({ ok: false, partial: false, error: new Error(`wire: ${message}`) })

const concat_bytes = (left, right) => {
  if (left.length === 0) return right.slice()
  if (right.length === 0) return left
  const out = new Uint8Array(left.length + right.length)
  out.set(left)
  out.set(right, left.length)
  return out
}

const concat_chunks = (chunks, total) => {
  const out = new Uint8Array(total)
  let at = 0
  for (const chunk of chunks) {
    out.set(chunk, at)
    at += chunk.length
  }
  return out
}

export const encode_header = (message, version = PROTOCOL_VERSION) => {
  const size = message.payload?.length ?? message.size ?? 0
  const opcode = message.opcode ?? 0
  const id = message.id ?? 0
  const word = ((opcode & 0xff) << 24) | (size & 0xffffff)
  const header_size = version >= 3 ? HDR_SIZE : HDR_SIZE_V0
  const bytes = new Uint8Array(header_size)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, id >>> 0, true)
  view.setUint32(4, word >>> 0, true)
  if (version >= 3) {
    view.setUint32(8, (message.seq ?? 0) >>> 0, true)
    view.setUint32(12, (message.n_fds ?? message.fds?.length ?? 0) >>> 0, true)
  }
  return bytes
}

export const encode_frame = (message, version = PROTOCOL_VERSION) => {
  if (message === null || typeof message !== 'object') return new Error('wire: message must be an object')
  const payload = message.payload instanceof Uint8Array ? message.payload : new Uint8Array(0)
  if (payload.length > MAX_PAYLOAD) return new Error('wire: payload exceeds 24-bit size')
  const fds = Array.isArray(message.fds) ? message.fds : []
  if (version >= 3 && fds.length > MAX_FDS) return new Error('wire: too many ancillary fds')
  const size = version >= 3 ? payload.length : payload.length
  const header = encode_header({
    id: message.id ?? 0,
    opcode: message.opcode ?? 0,
    seq: message.seq ?? 0,
    n_fds: version >= 3 ? fds.length : 0,
    size,
  }, version)
  if (payload.length === 0) return header
  const bytes = new Uint8Array(header.length + payload.length)
  bytes.set(header)
  bytes.set(payload, header.length)
  return bytes
}

const read_header_words = (bytes, at) => {
  if (!(bytes instanceof Uint8Array)) return failure('expected a Uint8Array')
  if (at < 0 || at + HDR_SIZE_V0 > bytes.length) return partial()
  const view = new DataView(bytes.buffer, bytes.byteOffset + at, Math.min(HDR_SIZE, bytes.length - at))
  const id = view.getUint32(0, true)
  const word = view.getUint32(4, true)
  return ok({
    id,
    word,
    opcode: (word >>> 24) & 0xff,
    size: word & 0xffffff,
    has_v3: bytes.length - at >= HDR_SIZE,
    seq: bytes.length - at >= 12 ? view.getUint32(8, true) : 0,
    n_fds: bytes.length - at >= 16 ? view.getUint32(12, true) : 0,
  }, at + HDR_SIZE_V0)
}

const decide_version = (header, at, bytes) => {
  if (header.id !== 0 || header.opcode !== 1) return PROTOCOL_VERSION
  if (bytes.length - at < HDR_SIZE) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset + at, HDR_SIZE)
  const fourth = view.getUint32(12, true)
  return fourth >= 4 ? 0 : PROTOCOL_VERSION
}

export const decode_frame = (bytes, at = 0, version = PROTOCOL_VERSION) => {
  if (!(bytes instanceof Uint8Array)) return failure('expected a Uint8Array')
  if (at < 0 || at > bytes.length) return failure('offset out of range')
  if (version < 3) {
    if (at + HDR_SIZE_V0 > bytes.length) return partial()
    const view = new DataView(bytes.buffer, bytes.byteOffset + at, HDR_SIZE_V0)
    const id = view.getUint32(0, true)
    const word = view.getUint32(4, true)
    const opcode = (word >>> 24) & 0xff
    const size = word & 0xffffff
    const end = at + HDR_SIZE_V0 + size
    if (end > bytes.length) return partial()
    return ok({
      id, opcode, size, seq: 0, nFds: 0,
      payload: bytes.slice(at + HDR_SIZE_V0, end),
      fds: [], version: 0,
    }, end)
  }
  if (at + HDR_SIZE > bytes.length) return partial()
  const view = new DataView(bytes.buffer, bytes.byteOffset + at, HDR_SIZE)
  const id = view.getUint32(0, true)
  const word = view.getUint32(4, true)
  const opcode = (word >>> 24) & 0xff
  const size = word & 0xffffff
  const seq = view.getUint32(8, true)
  const n_fds = view.getUint32(12, true)
  if (n_fds > MAX_FDS) return failure('too many ancillary fds')
  const end = at + HDR_SIZE + size
  if (end > bytes.length) return partial()
  return ok({
    id, opcode, size, seq, nFds: n_fds,
    payload: bytes.slice(at + HDR_SIZE, end),
    fds: [], version: 3,
  }, end)
}

export const create_reader = () => {
  let buffer = new Uint8Array(0)
  let version = null
  let fds_queue = []

  const feed = (bytes, fds = []) => {
    if (!(bytes instanceof Uint8Array)) return new Error('wire: feed expects bytes')
    if (!Array.isArray(fds)) return new Error('wire: feed expects an fd list')
    if (fds.length > 0) fds_queue.push(...fds)
    if (bytes.length > 0) buffer = concat_bytes(buffer, bytes)
    return null
  }

  const next = () => {
    if (buffer.length === 0) return partial()
    if (version === null) {
      const header = read_header_words(buffer, 0)
      if (!header.ok) return header
      const decided = decide_version(header.value, 0, buffer)
      if (decided === null) return partial()
      version = decided
    }
    const hdr_size = version >= 3 ? HDR_SIZE : HDR_SIZE_V0
    if (buffer.length < hdr_size) return partial()
    const view = new DataView(buffer.buffer, buffer.byteOffset, hdr_size)
    const id = view.getUint32(0, true)
    const word = view.getUint32(4, true)
    const opcode = (word >>> 24) & 0xff
    const size = word & 0xffffff
    const seq = version >= 3 ? view.getUint32(8, true) : 0
    const n_fds = version >= 3 ? view.getUint32(12, true) : 0
    if (n_fds > MAX_FDS) return failure('too many ancillary fds')
    const total = hdr_size + size
    if (buffer.length < total) return partial()
    if (fds_queue.length < n_fds) return failure('missing ancillary fds')
    const fds = n_fds > 0 ? fds_queue.splice(0, n_fds) : []
    const payload = buffer.slice(hdr_size, total)
    buffer = buffer.slice(total)
    return ok({ id, opcode, size, seq, nFds: n_fds, payload, fds, version }, total)
  }

  return {
    feed,
    next,
    get version() {
      return version ?? PROTOCOL_VERSION
    },
    negotiated: () => version !== null,
    pending_bytes: () => buffer.length,
    pending_fds: () => fds_queue.length,
    reset: () => {
      buffer = new Uint8Array(0)
      version = null
      fds_queue = []
    },
  }
}

export const create_writer = (options = {}) => {
  let version = options.version ?? PROTOCOL_VERSION
  const queue = []
  let pending = 0
  let seq = 0

  const write_message = (message) => {
    const fds = Array.isArray(message.fds) ? message.fds.slice() : []
    const payload = message.payload instanceof Uint8Array ? message.payload : new Uint8Array(0)
    if (payload.length > MAX_PAYLOAD) return new Error('wire: payload exceeds 24-bit size')
    const message_seq = Number.isInteger(message.seq) ? message.seq : seq
    if (!Number.isInteger(message.seq)) seq = (seq + 1) & ASYNC_SEQ_MASK
    const bytes = encode_frame({
      id: message.id ?? 0,
      opcode: message.opcode ?? 0,
      seq: message_seq,
      payload,
      fds,
    }, version)
    if (bytes instanceof Error) return bytes
    queue.push({ bytes, fds, sent: 0, fds_sent: fds.length === 0 })
    pending += bytes.length
    return null
  }

  const drain = (limit = Infinity) => {
    if (typeof limit !== 'number' || Number.isNaN(limit) || limit < 0) {
      return new Error('wire: invalid drain limit')
    }
    const chunks = []
    const ancillaries = []
    let produced = 0
    while (queue.length > 0 && produced < limit) {
      const entry = queue[0]
      const take = Math.min(entry.bytes.length - entry.sent, limit - produced)
      if (take <= 0) break
      if (!entry.fds_sent && entry.fds.length > 0) {
        ancillaries.push({ offset: produced, fds: entry.fds.slice() })
        entry.fds_sent = true
      }
      chunks.push(entry.bytes.subarray(entry.sent, entry.sent + take))
      entry.sent += take
      produced += take
      pending -= take
      if (entry.sent >= entry.bytes.length) queue.shift()
    }
    return { bytes: concat_chunks(chunks, produced), ancillaries }
  }

  return {
    write_message,
    drain,
    pending_bytes: () => pending,
    set_version: (next) => {
      version = next
      return null
    },
    get version() {
      return version
    },
  }
}
