export const MAX_FRAME_BYTES = 1024 * 1024
export const KIND_JSON = 0x4a
export const KIND_BINARY = 0x49
export const FRAME_KIND = Object.freeze({ JSON: KIND_JSON, BINARY: KIND_BINARY })
const HEADER_BYTES = 4
const encoder = new TextEncoder()
const decoder = new TextDecoder()
const view_of = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const concat = (parts) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}
const frame_of = (kind, body) => {
  const length = 1 + body.length
  if (length > MAX_FRAME_BYTES) return new Error(`tray ipc: frame of ${length} bytes exceeds ${MAX_FRAME_BYTES}`)
  const out = new Uint8Array(HEADER_BYTES + length)
  view_of(out).setUint32(0, length, true)
  out[4] = kind
  out.set(body, 5)
  return out
}
const encode_object = (message, label) => {
  if (message === null || typeof message !== 'object') return new Error(`tray ipc: ${label} must be an object`)
  try {
    const text = JSON.stringify(message)
    return typeof text === 'string' ? encoder.encode(text) : new Error(`tray ipc: ${label} must be serializable`)
  } catch (error) {
    return new Error(`tray ipc: cannot encode ${label}: ${error.message}`)
  }
}
const decode_object = (bytes, label) => {
  try {
    const parsed = JSON.parse(decoder.decode(bytes))
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed
      : new Error(`tray ipc: ${label} must be an object`)
  } catch (error) {
    return new Error(`tray ipc: invalid ${label}: ${error.message}`)
  }
}
export const encode_json_frame = (message) => {
  const bytes = encode_object(message, 'a JSON frame')
  return bytes instanceof Error ? bytes : frame_of(KIND_JSON, bytes)
}
export const encode_binary_frame = (header, payload = new Uint8Array(0)) => {
  if (header === null || typeof header !== 'object') return new Error('tray ipc: a binary frame needs a JSON header')
  const bytes = payload instanceof Uint8Array
    ? payload
    : payload instanceof ArrayBuffer
    ? new Uint8Array(payload)
    : ArrayBuffer.isView(payload)
    ? new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength)
    : null
  if (bytes === null) return new Error('tray ipc: binary payload must be bytes')
  const encoded = encode_object(header, 'frame header')
  if (encoded instanceof Error) return encoded
  const prefix = new Uint8Array(4)
  view_of(prefix).setUint32(0, encoded.length, true)
  return frame_of(KIND_BINARY, concat([prefix, encoded, bytes]))
}
export const encode_frame = (message, payload = null) =>
  payload === null || payload === undefined ? encode_json_frame(message) : encode_binary_frame(message, payload)
const decode_body = (kind, body) => {
  if (kind === KIND_JSON) {
    const parsed = decode_object(body, 'JSON frame')
    return parsed instanceof Error ? parsed : { kind: 'json', message: parsed }
  }
  if (kind === KIND_BINARY) {
    if (body.length < 4) return new Error('tray ipc: binary frame header is truncated')
    const header_length = view_of(body).getUint32(0, true)
    if (4 + header_length > body.length) return new Error('tray ipc: binary frame header exceeds the frame')
    const header = decode_object(body.subarray(4, 4 + header_length), 'binary header JSON')
    if (header instanceof Error) return new Error(`tray ipc: ${header.message}`)
    return { kind: 'binary', header, message: header, payload: body.subarray(4 + header_length) }
  }
  return new Error(`tray ipc: unknown frame kind 0x${Number(kind).toString(16)}`)
}
export const decode_frame = (bytes) => {
  if (!(bytes instanceof Uint8Array)) return new Error('tray ipc: frame must be bytes')
  if (bytes.length < HEADER_BYTES + 1) return new Error('tray ipc: frame is truncated')
  const length = view_of(bytes).getUint32(0, true)
  if (length <= 0 || length > MAX_FRAME_BYTES) return new Error(`tray ipc: invalid frame length ${length}`)
  if (bytes.length !== HEADER_BYTES + length) return new Error('tray ipc: frame length does not match its bytes')
  return decode_body(bytes[4], bytes.subarray(5))
}
export const decode_frames = (bytes) => {
  const source = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? 0)
  const frames = []
  let at = 0
  for (;;) {
    if (source.length - at < HEADER_BYTES + 1) break
    const length = view_of(source).getUint32(at, true)
    if (length <= 0 || length > MAX_FRAME_BYTES) {
      return { frames, rest: source.subarray(at), error: new Error(`tray ipc: invalid frame length ${length}`) }
    }
    const total = HEADER_BYTES + length
    if (source.length - at < total) break
    const decoded = decode_frame(source.subarray(at, at + total))
    if (decoded instanceof Error) return { frames, rest: source.subarray(at), error: decoded }
    frames.push(decoded)
    at += total
  }
  return { frames, rest: source.subarray(at), error: null }
}
export const create_frame_decoder = () => {
  let rest = new Uint8Array(0)
  return {
    push(chunk) {
      const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk ?? 0)
      const parsed = decode_frames(rest.length === 0 ? bytes : concat([rest, bytes]))
      rest = parsed.error === null ? parsed.rest : new Uint8Array(0)
      return { frames: parsed.frames, error: parsed.error }
    },
    reset() {
      rest = new Uint8Array(0)
    },
    pending() {
      return rest.length
    },
  }
}
