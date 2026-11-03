// base64 — the wire's byte-string encoding, independent of Buffer and btoa.

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const VALUES = new Map([...ALPHABET].map((character, index) => [character, index]))

const symbol = (bytes, index, slot) => {
  const a = bytes[index] ?? 0
  const b = bytes[index + 1] ?? 0
  const c = bytes[index + 2] ?? 0
  const value = (a << 16) | (b << 8) | c
  return ALPHABET[(value >>> (18 - slot * 6)) & 0x3f]
}

export const encode_base64 = (bytes) => {
  const output = []
  for (let index = 0; index < bytes.length; index += 3) {
    const remaining = bytes.length - index
    output.push(symbol(bytes, index, 0), symbol(bytes, index, 1))
    output.push(remaining > 1 ? symbol(bytes, index, 2) : '=')
    output.push(remaining > 2 ? symbol(bytes, index, 3) : '=')
  }
  return output.join('')
}

const invalid = (text) => text.replace(/=+$/, '').split('').some((character) => !VALUES.has(character))

const sextet = (text, index) => {
  const character = text[index]
  return character === '=' ? 0 : VALUES.get(character)
}

export const decode_base64 = (text) => {
  if (typeof text !== 'string' || text.length % 4 !== 0) return new Error('base64: length is not a multiple of four')
  if (invalid(text)) return new Error('base64: invalid character')
  const padded = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0
  if (text.endsWith('===')) return new Error('base64: invalid padding')
  const bytes = new Uint8Array((text.length / 4) * 3 - padded)
  let offset = 0
  for (let index = 0; index < text.length; index += 4) {
    const value = (sextet(text, index) << 18) | (sextet(text, index + 1) << 12) |
      (sextet(text, index + 2) << 6) | sextet(text, index + 3)
    if (offset < bytes.length) bytes[offset++] = (value >>> 16) & 0xff
    if (offset < bytes.length) bytes[offset++] = (value >>> 8) & 0xff
    if (offset < bytes.length) bytes[offset++] = value & 0xff
  }
  return bytes
}
