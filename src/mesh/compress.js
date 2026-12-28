// compress — optional deflate-raw frame payloads using the runtime's built-in
// CompressionStream/DecompressionStream. Negotiated through CAP_DEFLATE_RAW;
// raw payloads stay the default when either side cannot compress.

import { CAP_DEFLATE_RAW, MESSAGE_TYPES, frame_payload_bytes } from './protocol.js'
import { ENCODING_DEFLATE_RAW, ENCODING_RAW } from './wire.js'

const the_error = (error) => error
const as_bytes = (value) => {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  return null
}

export const compression_available = () =>
  typeof globalThis.CompressionStream === 'function' && typeof globalThis.DecompressionStream === 'function'

export const supports_deflate_raw = (caps) => Array.isArray(caps) && caps.includes(CAP_DEFLATE_RAW)

export const deflate_raw = async (bytes) => {
  const input = as_bytes(bytes)
  if (input === null) return new Error('deflate-raw input must be bytes')
  if (!compression_available()) return new Error('CompressionStream is unavailable')
  try {
    const raw = new Blob([input]).stream().pipeThrough(new CompressionStream('deflate-raw'))
    return new Uint8Array(await new Response(raw).arrayBuffer())
  } catch (error) {
    return the_error(error)
  }
}

export const inflate_raw = async (bytes) => {
  const input = as_bytes(bytes)
  if (input === null) return new Error('deflate-raw input must be bytes')
  if (!compression_available()) return new Error('DecompressionStream is unavailable')
  try {
    const raw = new Blob([input]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
    return new Uint8Array(await new Response(raw).arrayBuffer())
  } catch (error) {
    return the_error(error)
  }
}

export const encode_frame_payload = async (message, caps, options = {}) => {
  const payload = as_bytes(message?.payload) ?? new Uint8Array(0)
  if (message?.type !== MESSAGE_TYPES.FRAME || message.encoding === ENCODING_DEFLATE_RAW) {
    return { ok: true, message, compressed: false }
  }
  if (!supports_deflate_raw(caps) || !compression_available() || payload.length === 0) {
    return { ok: true, message: { ...message, encoding: ENCODING_RAW, payload }, compressed: false }
  }
  const compressed = await deflate_raw(payload)
  if (compressed instanceof Error) {
    if (options.fallback === false) return { ok: false, errors: [compressed.message] }
    return { ok: true, message: { ...message, encoding: ENCODING_RAW, payload }, compressed: false, error: compressed.message }
  }
  if (compressed.length >= payload.length && options.force !== true) {
    return { ok: true, message: { ...message, encoding: ENCODING_RAW, payload }, compressed: false }
  }
  return { ok: true, message: { ...message, encoding: ENCODING_DEFLATE_RAW, payload: compressed }, compressed: true }
}

export const decode_frame_payload = async (message, caps) => {
  if (message?.encoding !== ENCODING_DEFLATE_RAW) return { ok: true, message }
  if (!supports_deflate_raw(caps)) {
    return { ok: false, errors: ['peer sent a deflate-raw frame without negotiating the capability'] }
  }
  if (!compression_available()) return { ok: false, errors: ['DecompressionStream is unavailable'] }
  const inflated = await inflate_raw(message.payload)
  if (inflated instanceof Error) return { ok: false, errors: [`frame decompression failed: ${inflated.message}`] }
  const expected = frame_payload_bytes(message.metadata?.rects)
  if (inflated.length !== expected) {
    return { ok: false, errors: [`inflated frame payload must be ${expected} bytes, got ${inflated.length}`] }
  }
  return { ok: true, message: { ...message, encoding: ENCODING_RAW, payload: inflated }, compressed: true }
}
