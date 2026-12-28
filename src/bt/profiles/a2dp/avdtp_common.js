import { encode_capabilities } from './avdtp_codec.js'

export const EMPTY = new Uint8Array(0)
export const noop = () => {}

export const avdtp_error = (code, message) => {
  const error = new Error(message ?? `avdtp: ${code}`)
  error.code = code
  error.avdtpCode = code
  return error
}

export const capability_bytes = (value) => {
  if (value instanceof Uint8Array) return value
  if (Array.isArray(value)) return encode_capabilities(value)
  return EMPTY
}
