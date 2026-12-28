const crc_table = () => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) !== 0 ? (value >>> 1) ^ 0xedb88320 : value >>> 1
    }
    table[index] = value >>> 0
  }
  return table
}

const CRC_TABLE = crc_table()

export const crc32 = (bytes, start = 0, end = bytes.length) => {
  let value = 0xffffffff
  for (let at = start; at < end; at += 1) {
    value = CRC_TABLE[(value ^ bytes[at]) & 0xff] ^ (value >>> 8)
  }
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
