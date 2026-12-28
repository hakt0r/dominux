const TABLE = Uint32Array.from({ length: 256 }, (_, i) => {
  let v = i
  for (let b = 0; b < 8; b += 1) v = (v & 1) !== 0 ? (v >>> 1) ^ 0xedb88320 : v >>> 1
  return v >>> 0
})
export const crc32 = (bytes, start = 0, end = bytes.length) => {
  let value = 0xffffffff
  for (let at = start; at < end; at += 1) value = TABLE[(value ^ bytes[at]) & 0xff] ^ (value >>> 8)
  return (value ^ 0xffffffff) >>> 0
}
export const adler32 = (bytes, start = 0, end = bytes.length) => {
  let a = 1
  let b = 0
  for (let at = start; at < end; at += 1) {
    a = (a + bytes[at]) % 65521
    b = (b + a) % 65521
  }
  return ((b << 16) | a) >>> 0
}
