// protocol — the framed control protocol shared by the notify/sni services
// and the bar. Each frame is a 4-byte little-endian length, a kind byte ('J'
// UTF-8 JSON or 'I' a JSON header plus binary payload) and the body.

export const PROTOCOL_VERSION = 1
export const MAX_FRAME_BYTES = 1024 * 1024
export const KIND_JSON = 0x4a
export const KIND_BINARY = 0x49
export const FRAME_KIND = Object.freeze({ JSON: KIND_JSON, BINARY: KIND_BINARY })
export const KIND = Object.freeze({ json: KIND_JSON, binary: KIND_BINARY })

const HEADER_BYTES = 4
const encoder = new TextEncoder()
const decoder = new TextDecoder()

const view_of = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const concat = (parts) => {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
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

export const encode_json_frame = (message) => {
  if (message === null || typeof message !== 'object') return new Error('tray ipc: a JSON frame must be an object')
  let text = null
  try {
    text = JSON.stringify(message)
  } catch (error) {
    return new Error(`tray ipc: cannot encode frame: ${error.message}`)
  }
  if (typeof text !== 'string') return new Error('tray ipc: a JSON frame must be serializable')
  return frame_of(KIND_JSON, encoder.encode(text))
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
  let text = null
  try {
    text = JSON.stringify(header)
  } catch (error) {
    return new Error(`tray ipc: cannot encode frame header: ${error.message}`)
  }
  if (typeof text !== 'string') return new Error('tray ipc: binary header must be serializable')
  const header_bytes = encoder.encode(text)
  const prefix = new Uint8Array(4)
  view_of(prefix).setUint32(0, header_bytes.length, true)
  return frame_of(KIND_BINARY, concat([prefix, header_bytes, bytes]))
}

export const encode_frame = (message, payload = null) =>
  payload === null || payload === undefined
    ? encode_json_frame(message)
    : encode_binary_frame(message, payload)

const decode_body = (kind, body) => {
  if (kind === KIND_JSON) {
    let parsed = null
    try {
      parsed = JSON.parse(decoder.decode(body))
    } catch (error) {
      return new Error(`tray ipc: invalid JSON frame: ${error.message}`)
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return new Error('tray ipc: JSON frame must be an object')
    }
    return { kind: 'json', message: parsed }
  }
  if (kind === KIND_BINARY) {
    if (body.length < 4) return new Error('tray ipc: binary frame header is truncated')
    const header_length = view_of(body).getUint32(0, true)
    if (4 + header_length > body.length) return new Error('tray ipc: binary frame header exceeds the frame')
    let header = null
    try {
      header = JSON.parse(decoder.decode(body.subarray(4, 4 + header_length)))
    } catch (error) {
      return new Error(`tray ipc: invalid binary header JSON: ${error.message}`)
    }
    if (header === null || typeof header !== 'object' || Array.isArray(header)) {
      return new Error('tray ipc: binary frame header must be an object')
    }
    return { kind: 'binary', header, message: header, payload: body.subarray(4 + header_length) }
  }
  return new Error(`tray ipc: unknown frame kind 0x${Number(kind).toString(16)}`)
}

export const decode_frame = (bytes) => {
  if (!(bytes instanceof Uint8Array)) return new Error('tray ipc: frame must be bytes')
  const frame = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  if (frame.length < HEADER_BYTES + 1) return new Error('tray ipc: frame is truncated')
  const length = view_of(frame).getUint32(0, true)
  if (length <= 0 || length > MAX_FRAME_BYTES) return new Error(`tray ipc: invalid frame length ${length}`)
  if (frame.length !== HEADER_BYTES + length) return new Error('tray ipc: frame length does not match its bytes')
  return decode_body(frame[4], frame.subarray(5))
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
      const merged = rest.length === 0 ? bytes : concat([rest, bytes])
      const parsed = decode_frames(merged)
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

