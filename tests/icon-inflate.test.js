import { assert, test } from 'test:runner'
import { adler32, crc32 } from '../src/icon/checksum.js'
import { inflate, inflate_raw, inflate_zlib } from '../src/icon/inflate.js'

const encoder = new TextEncoder()

const from_hex = (text) => {
  const out = new Uint8Array(text.length / 2)
  for (let index = 0; index < out.length; index += 1) {
    out[index] = parseInt(text.slice(index * 2, index * 2 + 2), 16)
  }
  return out
}

const from_base64 = (text) => {
  const binary = atob(text)
  const out = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) out[index] = binary.charCodeAt(index)
  return out
}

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

const reverse_bits = (value, length) => {
  let result = 0
  for (let index = 0; index < length; index += 1) {
    result = (result << 1) | ((value >> index) & 1)
  }
  return result
}

const bit_writer = () => {
  const bytes = []
  let buffer = 0
  let count = 0
  const align = () => {
    if (count === 0) return
    bytes.push(buffer & 0xff)
    buffer = 0
    count = 0
  }
  const write_bits = (value, bits) => {
    buffer |= (value & ((1 << bits) - 1)) << count
    count += bits
    while (count >= 8) {
      bytes.push(buffer & 0xff)
      buffer >>>= 8
      count -= 8
    }
  }
  const write_bytes = (input) => {
    align()
    for (const byte of input) bytes.push(byte)
  }
  return {
    write_bits,
    write_bytes,
    align,
    finish: () => {
      align()
      return Uint8Array.from(bytes)
    },
  }
}

const canonical_codes = (lengths) => {
  const max_bits = Math.max(...lengths)
  const counts = new Array(max_bits + 1).fill(0)
  for (const length of lengths) {
    if (length > 0) counts[length] += 1
  }
  const next = new Array(max_bits + 1).fill(0)
  let code = 0
  for (let bits = 1; bits <= max_bits; bits += 1) {
    code = (code + counts[bits - 1]) << 1
    next[bits] = code
  }
  return lengths.map((length) => {
    if (length === 0) return null
    const value = next[length]
    next[length] += 1
    return { code: value, length }
  })
}

const write_symbol = (writer, codes, symbol) => {
  const entry = codes[symbol]
  writer.write_bits(reverse_bits(entry.code, entry.length), entry.length)
}

const fixed_lengths = () => {
  const lengths = new Array(288).fill(8)
  for (let index = 144; index < 256; index += 1) lengths[index] = 9
  for (let index = 256; index < 280; index += 1) lengths[index] = 7
  return lengths
}

const FIXED_LITERAL_CODES = canonical_codes(fixed_lengths())
const FIXED_DISTANCE_CODES = canonical_codes(new Array(32).fill(5))

const fixed_block = (data, final = true) => {
  const writer = bit_writer()
  writer.write_bits(final ? 1 : 0, 1)
  writer.write_bits(1, 2)
  for (const byte of data) write_symbol(writer, FIXED_LITERAL_CODES, byte)
  write_symbol(writer, FIXED_LITERAL_CODES, 256)
  return writer.finish()
}

const stored_stream = (parts) => {
  const writer = bit_writer()
  parts.forEach((part, index) => {
    writer.write_bits(index === parts.length - 1 ? 1 : 0, 1)
    writer.write_bits(0, 2)
    writer.align()
    const length = part.length
    writer.write_bytes(Uint8Array.from([
      length & 0xff,
      (length >> 8) & 0xff,
      ~length & 0xff,
      (~length >> 8) & 0xff,
    ]))
    writer.write_bytes(part)
  })
  return writer.finish()
}

const dynamic_block = (data) => {
  const writer = bit_writer()
  writer.write_bits(1, 1)
  writer.write_bits(2, 2)
  writer.write_bits(29, 5)
  writer.write_bits(29, 5)
  writer.write_bits(14, 4)
  const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]
  const code_lengths = new Array(19).fill(0)
  code_lengths[0] = 2
  code_lengths[1] = 2
  code_lengths[8] = 2
  code_lengths[9] = 2
  for (let index = 0; index < 18; index += 1) writer.write_bits(code_lengths[order[index]], 3)
  const code_codes = canonical_codes(code_lengths)
  for (let index = 0; index < 255; index += 1) write_symbol(writer, code_codes, 8)
  write_symbol(writer, code_codes, 9)
  write_symbol(writer, code_codes, 9)
  for (let index = 0; index < 29; index += 1) write_symbol(writer, code_codes, 0)
  write_symbol(writer, code_codes, 1)
  for (let index = 0; index < 29; index += 1) write_symbol(writer, code_codes, 0)
  const literal_lengths = new Array(286).fill(0)
  for (let index = 0; index < 255; index += 1) literal_lengths[index] = 8
  literal_lengths[255] = 9
  literal_lengths[256] = 9
  const literal_codes = canonical_codes(literal_lengths)
  for (const byte of data) write_symbol(writer, literal_codes, byte)
  write_symbol(writer, literal_codes, 256)
  return writer.finish()
}

const wrap_zlib = (raw, plain) => {
  const out = new Uint8Array(2 + raw.length + 4)
  out[0] = 0x78
  out[1] = 0x01
  out.set(raw, 2)
  const check = adler32(plain)
  const at = 2 + raw.length
  out[at] = (check >>> 24) & 0xff
  out[at + 1] = (check >>> 16) & 0xff
  out[at + 2] = (check >>> 8) & 0xff
  out[at + 3] = check & 0xff
  return out
}

const valid_flag = (cmf, flag) => {
  for (let check = 0; check < 32; check += 1) {
    if (((cmf << 8) | (flag | check)) % 31 === 0) return flag | check
  }
  return flag
}

const bytes_equal = (left, right) => {
  assert.equal(left.length, right.length)
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false
  }
  return true
}

test('checksum helpers match standard CRC-32 and Adler-32 vectors', () => {
  const input = encoder.encode('123456789')
  assert.equal(crc32(input), 0xcbf43926)
  assert.equal(adler32(input), 0x091e01de)
  assert.equal(crc32(encoder.encode('')), 0)
  assert.equal(adler32(encoder.encode('')), 1)
  assert.equal(crc32(input, 0, 4), crc32(encoder.encode('1234')))
})

test('inflate_raw decodes stored blocks, including multiple blocks', () => {
  const single = encoder.encode('stored block payload')
  assert.deepEqual([...inflate_raw(stored_stream([single]))], [...single])
  const first = encoder.encode('first part ')
  const second = encoder.encode('second part')
  const result = inflate_raw(stored_stream([first, second]))
  assert.deepEqual([...result], [...concat([first, second])])
  assert.deepEqual([...inflate_raw(stored_stream([new Uint8Array(0)]))], [])
})

test('inflate_raw decodes hand-built and real zlib fixed Huffman blocks', () => {
  const text = encoder.encode('fixed huffman block works!')
  assert.deepEqual([...inflate_raw(fixed_block(text))], [...text])
  const real = from_hex('cb48cdc9c957c8402701')
  assert.deepEqual([...inflate_raw(real)], [...encoder.encode('hello hello hello hello')])
})

test('inflate_raw decodes hand-built and real zlib dynamic Huffman blocks', () => {
  const text = encoder.encode('dynamic huffman block works')
  assert.deepEqual([...inflate_raw(dynamic_block(text))], [...text])
  const real = from_base64(
    '7crHFYAgFEXBVl4FVkMDBjD7EcVUvdbhuesZ13mtua9HVcnORcEuDXmOm+zwSfvHU/ncaqwt5MhkMplMJpPJZDKZ/Jf8Ag==',
  )
  const expected = encoder.encode('The quick brown fox jumps over the lazy dog. '.repeat(80))
  assert.deepEqual([...inflate_raw(real)], [...expected])
})

test('inflate_zlib validates the wrapper and decodes real zlib streams', () => {
  const text = encoder.encode('wrapper text')
  const wrapped = wrap_zlib(fixed_block(text), text)
  assert.deepEqual([...inflate_zlib(wrapped)], [...text])
  assert.equal(inflate, inflate_zlib)
  const real_fixed = from_hex('78dacb48cdc9c957c8402701680308b1')
  assert.deepEqual([...inflate_zlib(real_fixed)], [...encoder.encode('hello hello hello hello')])
  const real_dynamic = from_base64(
    'eNrtyscVgCAURcFWXgVWQwMGMPsRxVS91uG56xnXea25r0dVyc5FwS4NeY6b7PBJ+8dT+dxqrC3kyGQymUwmk8lkMpn8l/wC8xQMfA==',
  )
  assert.deepEqual(
    [...inflate_zlib(real_dynamic)],
    [...encoder.encode('The quick brown fox jumps over the lazy dog. '.repeat(80))],
  )
})

test('inflate_zlib rejects malformed wrappers, checksums and trailing bytes', () => {
  const text = encoder.encode('data')
  const raw = fixed_block(text)
  const wrapped = wrap_zlib(raw, text)
  assert.ok(inflate_zlib(new Uint8Array([0x78])) instanceof Error)
  assert.ok(inflate_zlib(Uint8Array.from([0x79, ...wrapped.subarray(1)])) instanceof Error)
  assert.ok(inflate_zlib(Uint8Array.from([0x88, ...wrapped.subarray(1)])) instanceof Error)
  assert.ok(inflate_zlib(Uint8Array.from([0x78, 0xdb, ...wrapped.subarray(2)])) instanceof Error)
  const dictionary_flag = valid_flag(0x78, 0x20)
  assert.ok(inflate_zlib(Uint8Array.from([0x78, dictionary_flag, ...wrapped.subarray(2)])) instanceof Error)
  const bad_adler = Uint8Array.from(wrapped)
  bad_adler[bad_adler.length - 1] ^= 0xff
  assert.ok(inflate_zlib(bad_adler) instanceof Error)
  assert.deepEqual([...inflate_zlib(bad_adler, { check_adler: false })], [...text])
  const trailing = concat([
    wrapped.subarray(0, wrapped.length - 4),
    Uint8Array.from([0]),
    wrapped.subarray(wrapped.length - 4),
  ])
  assert.ok(inflate_zlib(trailing) instanceof Error)
})

test('inflate_raw rejects bad stored headers, truncation and reserved blocks', () => {
  const payload = encoder.encode('abc')
  const mismatch = stored_stream([payload])
  mismatch[3] ^= 0xff
  assert.ok(inflate_raw(mismatch) instanceof Error)
  const truncated = stored_stream([payload]).subarray(0, 7)
  assert.ok(inflate_raw(truncated) instanceof Error)
  assert.ok(inflate_raw(Uint8Array.from([0x07])) instanceof Error)
  assert.ok(inflate_raw(fixed_block(encoder.encode('cut')).subarray(0, 2)) instanceof Error)
  const writer = bit_writer()
  writer.write_bits(1, 1)
  writer.write_bits(3, 2)
  assert.ok(inflate_raw(writer.finish()) instanceof Error)
})

test('inflate_raw rejects invalid Huffman tables and invalid codes', () => {
  const oversubscribed = bit_writer()
  oversubscribed.write_bits(1, 1)
  oversubscribed.write_bits(2, 2)
  oversubscribed.write_bits(0, 5)
  oversubscribed.write_bits(0, 5)
  oversubscribed.write_bits(0, 4)
  for (let index = 0; index < 4; index += 1) oversubscribed.write_bits(1, 3)
  assert.ok(inflate_raw(oversubscribed.finish()) instanceof Error)
  const incomplete = bit_writer()
  incomplete.write_bits(1, 1)
  incomplete.write_bits(2, 2)
  incomplete.write_bits(0, 5)
  incomplete.write_bits(0, 5)
  incomplete.write_bits(0, 4)
  for (let index = 0; index < 4; index += 1) incomplete.write_bits(0, 3)
  assert.ok(inflate_raw(incomplete.finish()) instanceof Error)
  const invalid_length = bit_writer()
  invalid_length.write_bits(1, 1)
  invalid_length.write_bits(1, 2)
  write_symbol(invalid_length, FIXED_LITERAL_CODES, 286)
  assert.ok(inflate_raw(invalid_length.finish()) instanceof Error)
  const far_distance = bit_writer()
  far_distance.write_bits(1, 1)
  far_distance.write_bits(1, 2)
  write_symbol(far_distance, FIXED_LITERAL_CODES, 257)
  write_symbol(far_distance, FIXED_DISTANCE_CODES, 0)
  assert.ok(inflate_raw(far_distance.finish()) instanceof Error)
})

test('inflate enforces output limits and validates the limit option', () => {
  const payload = encoder.encode('0123456789')
  const stored = stored_stream([payload])
  assert.deepEqual([...inflate_raw(stored, { max_output: 10 })], [...payload])
  assert.ok(inflate_raw(stored, { max_output: 9 }) instanceof Error)
  assert.ok(inflate_raw(stored, { max_output: 0 }) instanceof Error)
  assert.ok(inflate_raw(stored, { max_output: -1 }) instanceof Error)
  assert.ok(inflate_raw(stored, { max_output: 1.5 }) instanceof Error)
  assert.deepEqual([...inflate_raw(stored_stream([new Uint8Array(0)]), { max_output: 0 })], [])
  const wrapped = wrap_zlib(fixed_block(payload), payload)
  assert.ok(inflate_zlib(wrapped, { max_output: 5 }) instanceof Error)
  assert.ok(bytes_equal(inflate_zlib(wrapped, { max_output: 10 }), payload))
})
