const cosCache = new Map()
const cosine_table = (size) => {
  const cached = cosCache.get(size)
  if (cached !== undefined) return cached
  const table = Array.from(
    { length: size },
    (_, k) => Float64Array.from({ length: size }, (_, n) => Math.cos((Math.PI / size) * (n + 0.5) * (k + 0.5))),
  )
  cosCache.set(size, table)
  return table
}
export const forward_dct = (samples, size) => {
  const table = cosine_table(size)
  const out = new Float64Array(size)
  for (let k = 0; k < size; k += 1) {
    let sum = 0
    for (let n = 0; n < size; n += 1) sum += samples[n] * table[k][n]
    out[k] = sum / size
  }
  return out
}
export const inverse_dct = (values, size) => {
  const table = cosine_table(size)
  const out = new Float64Array(size)
  for (let n = 0; n < size; n += 1) {
    let sum = 0
    for (let k = 0; k < size; k += 1) sum += values[k] * table[k][n]
    out[n] = sum * 2
  }
  return out
}
export class BitWriter {
  constructor(bytes, bitpos) {
    this.bytes = bytes
    this.bitpos = bitpos
  }
  write(value, bits) {
    for (let index = bits - 1; index >= 0; index -= 1) {
      if ((value >>> index) & 1) {
        const byteIndex = this.bitpos >> 3
        this.bytes[byteIndex] |= 1 << (7 - (this.bitpos & 7))
      }
      this.bitpos += 1
    }
  }
}
export class BitReader {
  constructor(bytes, bitpos) {
    this.bytes = bytes
    this.bitpos = bitpos
  }
  read(bits) {
    let value = 0
    for (let index = 0; index < bits; index += 1) {
      const byteIndex = this.bitpos >> 3
      const byte = byteIndex < this.bytes.length ? this.bytes[byteIndex] : 0
      value = (value << 1) | ((byte >> (7 - (this.bitpos & 7))) & 1)
      this.bitpos += 1
    }
    return value
  }
  skip(bits) {
    this.bitpos += bits
  }
}
