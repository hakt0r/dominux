export const HMAC_HASH = 'SHA-256'

const encoder = new TextEncoder()
const the_error = (error) => error
const HEX_BYTES = /^[0-9a-fA-F]*$/

export const to_bytes = (value) => {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  return encoder.encode(String(value ?? ''))
}

export const to_hex = (value) => {
  const bytes = to_bytes(value)
  let text = ''
  for (const byte of bytes) text += byte.toString(16).padStart(2, '0')
  return text
}

export const from_hex = (text) => {
  if (typeof text !== 'string' || text.length % 2 !== 0 || !HEX_BYTES.test(text)) return null
  const out = new Uint8Array(text.length / 2)
  for (let index = 0; index < out.length; index++) out[index] = Number.parseInt(text.slice(index * 2, index * 2 + 2), 16)
  return out
}

export const timing_safe_equal = (left, right) => {
  const a = to_bytes(left)
  const b = to_bytes(right)
  let diff = a.length ^ b.length
  const length = Math.max(a.length, b.length)
  for (let index = 0; index < length; index++) diff |= (a[index] ?? 0) ^ (b[index] ?? 0)
  return diff === 0
}

export const hmac_sha256 = async (key, data, subtle = globalThis.crypto?.subtle) => {
  if (subtle === undefined || subtle === null || typeof subtle.importKey !== 'function') {
    return new Error('crypto.subtle HMAC-SHA256 is unavailable')
  }
  const imported = await Promise.resolve()
    .then(() => subtle.importKey('raw', to_bytes(key), { name: 'HMAC', hash: HMAC_HASH }, false, ['sign']))
    .catch(the_error)
  if (imported instanceof Error) return imported
  const mac = await Promise.resolve().then(() => subtle.sign('HMAC', imported, to_bytes(data))).catch(the_error)
  return mac instanceof Error ? mac : new Uint8Array(mac)
}

export const hmac_sha256_hex = async (key, data, subtle = globalThis.crypto?.subtle) => {
  const mac = await hmac_sha256(key, data, subtle)
  return mac instanceof Error ? mac : to_hex(mac)
}

export const hmac_verify = async (key, data, expected, subtle = globalThis.crypto?.subtle) => {
  const expected_bytes = typeof expected === 'string' ? from_hex(expected) : to_bytes(expected)
  if (expected_bytes === null) return false
  const actual = await hmac_sha256(key, data, subtle)
  if (actual instanceof Error) return actual
  return timing_safe_equal(actual, expected_bytes)
}
