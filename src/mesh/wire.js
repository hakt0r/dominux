export const MAGIC_TEXT = 'DMSH'
export const MAGIC = Uint8Array.of(0x44, 0x4d, 0x53, 0x48)
export const VERSION = 1
export const HEADER_BYTES = 24
export const MAX_METADATA_BYTES = 1024 * 1024
export const MAX_PAYLOAD_BYTES = 16 * 1024 * 1024
export const ENCODING_RAW = 0
export const ENCODING_DEFLATE_RAW = 1
export const ENCODINGS = Object.freeze([ENCODING_RAW, ENCODING_DEFLATE_RAW])
export const OFFSETS = Object.freeze({
  magic: 0,
  version: 4,
  type: 6,
  flags: 7,
  sequence: 8,
  metadataLength: 12,
  payloadLength: 16,
  encoding: 20,
})

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const is_object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

const as_bytes = (value) => {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  return null
}

const header_record = (raw = {}) => {
  const source = is_object(raw) ? raw : {}
  return {
    magic: source.magic ?? MAGIC_TEXT,
    version: source.version ?? VERSION,
    type: source.type,
    flags: source.flags ?? 0,
    sequence: source.sequence ?? 0,
    metadataLength: source.metadataLength,
    payloadLength: source.payloadLength,
    encoding: source.encoding ?? ENCODING_RAW,
  }
}

const header_errors = (header) => {
  const errors = []
  if (header.magic !== MAGIC_TEXT) errors.push(`bad magic ${JSON.stringify(header.magic)}`)
  if (header.version !== VERSION) errors.push(`unsupported version ${JSON.stringify(header.version)}`)
  if (!Number.isInteger(header.type) || header.type < 0 || header.type > 0xff) errors.push('type must be a uint8')
  if (!Number.isInteger(header.flags) || header.flags < 0 || header.flags > 0xff) errors.push('flags must be a uint8')
  if (!Number.isInteger(header.sequence) || header.sequence < 0 || header.sequence > 0xffffffff) errors.push('sequence must be a uint32')
  if (!Number.isInteger(header.metadataLength) || header.metadataLength < 0) errors.push('metadataLength must be a non-negative integer')
  else if (header.metadataLength > MAX_METADATA_BYTES) errors.push(`metadata length exceeds ${MAX_METADATA_BYTES} bytes`)
  if (!Number.isInteger(header.payloadLength) || header.payloadLength < 0) errors.push('payloadLength must be a non-negative integer')
  else if (header.payloadLength > MAX_PAYLOAD_BYTES) errors.push(`payload length exceeds ${MAX_PAYLOAD_BYTES} bytes`)
  if (!ENCODINGS.includes(header.encoding)) errors.push(`unknown payload encoding ${JSON.stringify(header.encoding)}`)
  return errors
}

export const encode_header = (raw = {}) => {
  const header = header_record(raw)
  const errors = header_errors(header)
  if (errors.length > 0) return { ok: false, errors }
  const bytes = new Uint8Array(HEADER_BYTES)
  bytes.set(MAGIC, 0)
  const view = new DataView(bytes.buffer)
  view.setUint16(OFFSETS.version, header.version, true)
  view.setUint8(OFFSETS.type, header.type)
  view.setUint8(OFFSETS.flags, header.flags)
  view.setUint32(OFFSETS.sequence, header.sequence, true)
  view.setUint32(OFFSETS.metadataLength, header.metadataLength, true)
  view.setUint32(OFFSETS.payloadLength, header.payloadLength, true)
  view.setUint32(OFFSETS.encoding, header.encoding, true)
  return { ok: true, bytes, header }
}

export const decode_header = (input, offset = 0) => {
  const bytes = as_bytes(input)
  if (bytes === null) return { ok: false, errors: ['header must be bytes'] }
  if (!Number.isInteger(offset) || offset < 0 || offset + HEADER_BYTES > bytes.length) {
    return { ok: false, errors: ['incomplete header'], incomplete: true }
  }
  for (let index = 0; index < MAGIC.length; index++) {
    if (bytes[offset + index] !== MAGIC[index]) return { ok: false, errors: ['bad magic'] }
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, HEADER_BYTES)
  const header = {
    magic: MAGIC_TEXT,
    version: view.getUint16(OFFSETS.version, true),
    type: view.getUint8(OFFSETS.type),
    flags: view.getUint8(OFFSETS.flags),
    sequence: view.getUint32(OFFSETS.sequence, true),
    metadataLength: view.getUint32(OFFSETS.metadataLength, true),
    payloadLength: view.getUint32(OFFSETS.payloadLength, true),
    encoding: view.getUint32(OFFSETS.encoding, true),
  }
  const errors = header_errors(header)
  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, header }
}

const to_metadata_bytes = (metadata) => {
  if (metadata instanceof Uint8Array) return { ok: true, bytes: metadata }
  if (typeof metadata === 'string') return { ok: true, bytes: encoder.encode(metadata) }
  if (metadata === undefined || metadata === null) return { ok: true, bytes: encoder.encode('{}') }
  if (!is_object(metadata)) return { ok: false, errors: ['metadata must be an object, JSON string or bytes'] }
  try {
    return { ok: true, bytes: encoder.encode(JSON.stringify(metadata)) }
  } catch (error) {
    return { ok: false, errors: [`metadata is not serializable: ${error.message}`] }
  }
}

export const decode_metadata = (input) => {
  const bytes = as_bytes(input)
  if (bytes === null) return { ok: false, errors: ['metadata must be bytes'] }
  if (bytes.length > MAX_METADATA_BYTES) return { ok: false, errors: [`metadata length exceeds ${MAX_METADATA_BYTES} bytes`] }
  const text = decoder.decode(bytes)
  let value = null
  try {
    value = JSON.parse(text)
  } catch (error) {
    return { ok: false, errors: [`invalid metadata JSON: ${error.message}`] }
  }
  if (!is_object(value)) return { ok: false, errors: ['metadata JSON must be an object'] }
  return { ok: true, value }
}

const to_payload_bytes = (payload) => {
  if (payload === undefined || payload === null) return { ok: true, bytes: new Uint8Array(0) }
  const bytes = as_bytes(payload)
  if (bytes === null) return { ok: false, errors: ['payload must be bytes'] }
  if (bytes.length > MAX_PAYLOAD_BYTES) return { ok: false, errors: [`payload length exceeds ${MAX_PAYLOAD_BYTES} bytes`] }
  return { ok: true, bytes }
}

export const encode_frame = (fields = {}) => {
  if (!is_object(fields)) return { ok: false, errors: ['frame must be an object'] }
  const metadata = to_metadata_bytes(fields.metadata)
  if (!metadata.ok) return metadata
  if (metadata.bytes.length > MAX_METADATA_BYTES) {
    return { ok: false, errors: [`metadata length exceeds ${MAX_METADATA_BYTES} bytes`] }
  }
  const checked_metadata = decode_metadata(metadata.bytes)
  if (!checked_metadata.ok) return checked_metadata
  const payload = to_payload_bytes(fields.payload)
  if (!payload.ok) return payload
  const header_result = encode_header({
    version: fields.version ?? VERSION,
    type: fields.type,
    flags: fields.flags ?? 0,
    sequence: fields.sequence ?? 0,
    metadataLength: metadata.bytes.length,
    payloadLength: payload.bytes.length,
    encoding: fields.encoding ?? ENCODING_RAW,
  })
  if (!header_result.ok) return header_result
  const bytes = new Uint8Array(HEADER_BYTES + metadata.bytes.length + payload.bytes.length)
  bytes.set(header_result.bytes, 0)
  bytes.set(metadata.bytes, HEADER_BYTES)
  bytes.set(payload.bytes, HEADER_BYTES + metadata.bytes.length)
  return {
    ok: true,
    bytes,
    header: header_result.header,
    metadata: checked_metadata.value,
    metadataBytes: metadata.bytes,
    payloadBytes: payload.bytes,
  }
}

export const decode_frame = (input, offset = 0) => {
  const bytes = as_bytes(input)
  if (bytes === null) return { ok: false, errors: ['frame must be bytes'] }
  const header_result = decode_header(bytes, offset)
  if (!header_result.ok) return header_result
  const header = header_result.header
  const total = HEADER_BYTES + header.metadataLength + header.payloadLength
  if (offset + total > bytes.length) return { ok: false, errors: ['incomplete frame'], incomplete: true }
  const start = offset + HEADER_BYTES
  const metadataBytes = bytes.slice(start, start + header.metadataLength)
  const payload = bytes.slice(start + header.metadataLength, start + header.metadataLength + header.payloadLength)
  const metadata = decode_metadata(metadataBytes)
  if (!metadata.ok) return metadata
  const frame = {
    version: header.version,
    type: header.type,
    flags: header.flags,
    sequence: header.sequence,
    encoding: header.encoding,
    metadata: metadata.value,
    metadataBytes,
    payload,
    header,
  }
  return { ok: true, frame, consumed: total }
}

const concat_bytes = (left, right) => {
  if (left.length === 0) return right
  const out = new Uint8Array(left.length + right.length)
  out.set(left, 0)
  out.set(right, left.length)
  return out
}

export const create_accumulator = () => {
  let pending = new Uint8Array(0)
  const reset = () => {
    pending = new Uint8Array(0)
  }
  const push = (chunk) => {
    const bytes = as_bytes(chunk)
    if (bytes === null) return { ok: false, errors: ['chunk must be bytes'] }
    pending = concat_bytes(pending, bytes.slice())
    const frames = []
    let offset = 0
    while (pending.length - offset >= HEADER_BYTES) {
      const header_result = decode_header(pending, offset)
      if (!header_result.ok) {
        reset()
        return header_result
      }
      const total = HEADER_BYTES + header_result.header.metadataLength + header_result.header.payloadLength
      if (pending.length - offset < total) break
      const frame_result = decode_frame(pending, offset)
      if (!frame_result.ok) {
        reset()
        return frame_result
      }
      frames.push(frame_result.frame)
      offset += total
    }
    pending = offset === 0 ? pending : pending.slice(offset)
    return { ok: true, frames, pending: pending.length }
  }
  return { push, reset, pending: () => pending.length }
}
