import { the_error } from '../async.js'
import { CAP_DEFLATE_RAW, frame_payload_bytes, MESSAGE_TYPES } from './protocol.js'
import { ENCODING_DEFLATE_RAW, ENCODING_RAW } from './wire.js'
const as_bytes = (value) => {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  return null
}
export const compression_available = () =>
  typeof globalThis.CompressionStream === 'function' && typeof globalThis.DecompressionStream === 'function'
export const supports_deflate_raw = (caps) => Array.isArray(caps) && caps.includes(CAP_DEFLATE_RAW)
const transform = async (bytes, Stream, unavailable) => {
  const input = as_bytes(bytes)
  if (input === null) return new Error('deflate-raw input must be bytes')
  if (!compression_available()) return new Error(unavailable)
  try {
    const raw = new Blob([input]).stream().pipeThrough(new Stream('deflate-raw'))
    return new Uint8Array(await new Response(raw).arrayBuffer())
  } catch (error) {
    return the_error(error)
  }
}
export const deflate_raw = (bytes) => transform(bytes, CompressionStream, 'CompressionStream is unavailable')
export const inflate_raw = (bytes) => transform(bytes, DecompressionStream, 'DecompressionStream is unavailable')
export const encode_frame_payload = async (message, caps, options = {}) => {
  const payload = as_bytes(message?.payload) ?? new Uint8Array(0)
  const raw = { ...message, encoding: ENCODING_RAW, payload }
  if (message?.type !== MESSAGE_TYPES.FRAME || message.encoding === ENCODING_DEFLATE_RAW) {
    return { ok: true, message, compressed: false }
  }
  if (!supports_deflate_raw(caps) || !compression_available() || payload.length === 0) {
    return { ok: true, message: raw, compressed: false }
  }
  const compressed = await deflate_raw(payload)
  if (compressed instanceof Error) {
    return options.fallback === false
      ? { ok: false, errors: [compressed.message] }
      : { ok: true, message: raw, compressed: false, error: compressed.message }
  }
  if (compressed.length >= payload.length && options.force !== true) {
    return { ok: true, message: raw, compressed: false }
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
