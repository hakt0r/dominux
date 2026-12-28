export const LENGTH_BASE = Uint16Array.from([
  3,
  4,
  5,
  6,
  7,
  8,
  9,
  10,
  11,
  13,
  15,
  17,
  19,
  23,
  27,
  31,
  35,
  43,
  51,
  59,
  67,
  83,
  99,
  115,
  131,
  163,
  195,
  227,
  258,
])
export const LENGTH_EXTRA = Uint8Array.from([
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  1,
  1,
  1,
  1,
  2,
  2,
  2,
  2,
  3,
  3,
  3,
  3,
  4,
  4,
  4,
  4,
  5,
  5,
  5,
  5,
  0,
])
export const DISTANCE_BASE = Uint16Array.from([
  1,
  2,
  3,
  4,
  5,
  7,
  9,
  13,
  17,
  25,
  33,
  49,
  65,
  97,
  129,
  193,
  257,
  385,
  513,
  769,
  1025,
  1537,
  2049,
  3073,
  4097,
  6145,
  8193,
  12289,
  16385,
  24577,
])
export const DISTANCE_EXTRA = Uint8Array.from([
  0,
  0,
  0,
  0,
  1,
  1,
  2,
  2,
  3,
  3,
  4,
  4,
  5,
  5,
  6,
  6,
  7,
  7,
  8,
  8,
  9,
  9,
  10,
  10,
  11,
  11,
  12,
  12,
  13,
  13,
])
export const ORDER = Uint8Array.from([16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15])
export const build_table = (lengths, max_bits, kind) => {
  const counts = new Uint16Array(max_bits + 1)
  let max_seen = 0
  let left = 1
  let total = 0
  for (const length of lengths) {
    if (length > max_bits) return new Error('inflate: code length exceeds the Huffman limit')
    counts[length] += 1
    if (length > max_seen) max_seen = length
  }
  for (let length = 1; length <= max_bits; length += 1) {
    left = (left << 1) - counts[length]
    if (left < 0) return new Error('inflate: over-subscribed Huffman table')
  }
  if (left > 0 && (kind === 'complete' || max_seen !== 1)) return new Error('inflate: incomplete Huffman table')
  const offsets = new Uint16Array(max_bits + 1)
  for (let length = 1; length <= max_bits; length += 1) {
    offsets[length] = total
    total += counts[length]
  }
  const symbols = new Uint16Array(total)
  for (let symbol = 0; symbol < lengths.length; symbol += 1) {
    const length = lengths[symbol]
    if (length !== 0) symbols[offsets[length]++] = symbol
  }
  return { counts, symbols, max_bits }
}
const fixed_lengths = () => {
  const lengths = new Uint8Array(288)
  lengths.fill(8, 0, 144)
  lengths.fill(9, 144, 256)
  lengths.fill(7, 256, 280)
  lengths.fill(8, 280, 288)
  return lengths
}
export const FIXED_LITERAL = build_table(fixed_lengths(), 15, 'complete')
export const FIXED_DISTANCE = build_table(new Uint8Array(32).fill(5), 15, 'complete')
