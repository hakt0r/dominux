import { MAX_SIGNATURE_LENGTH, valid_signature } from './signature.js'
import { decode_utf8 } from './validate.js'
const ENCODER = new TextEncoder()
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER)
const MIN_SAFE = BigInt(Number.MIN_SAFE_INTEGER)
export const MAX_ARRAY_LENGTH = 1 << 26
const to_bigint = (value) => (typeof value === 'bigint' ? value : BigInt(Math.trunc(value)))
const narrow = (value) => (value >= MIN_SAFE && value <= MAX_SAFE ? Number(value) : value)
const encode_utf8 = (value) => {
  if (typeof value !== 'string') throw new Error('dbus: string value must be a string')
  if (value.includes('\0')) throw new Error('dbus: string contains an embedded NUL')
  const bytes = ENCODER.encode(value)
  if (bytes.length > MAX_ARRAY_LENGTH) throw new Error('dbus: string exceeds maximum length')
  return bytes
}
export const create_writer = (littleEndian) => {
  let buffer = new Uint8Array(256)
  let position = 0
  const ensure = (extra) => {
    if (position + extra <= buffer.length) return
    let size = buffer.length * 2
    while (size < position + extra) size *= 2
    const next = new Uint8Array(size)
    next.set(buffer.subarray(0, position))
    buffer = next
  }
  const view = () => new DataView(buffer.buffer)
  const num = (size, align, set) => (value) => {
    writer.align(align)
    ensure(size)
    set(view(), position, value, littleEndian)
    position += size
  }
  const writer = {
    littleEndian,
    get position() {
      return position
    },
    align(alignment) {
      const padding = (alignment - (position % alignment)) % alignment
      ensure(padding)
      position += padding
    },
    u8(value) {
      ensure(1)
      buffer[position++] = value & 0xff
    },
    u16: num(2, 2, (v, at, x, le) => v.setUint16(at, x, le)),
    i16: num(2, 2, (v, at, x, le) => v.setInt16(at, x, le)),
    u32: num(4, 4, (v, at, x, le) => v.setUint32(at, x >>> 0, le)),
    i32: num(4, 4, (v, at, x, le) => v.setInt32(at, x | 0, le)),
    u64: num(8, 8, (v, at, x, le) => v.setBigUint64(at, to_bigint(x), le)),
    i64: num(8, 8, (v, at, x, le) => v.setBigInt64(at, to_bigint(x), le)),
    f64: num(8, 8, (v, at, x, le) => v.setFloat64(at, x, le)),
    raw(bytes) {
      ensure(bytes.length)
      buffer.set(bytes, position)
      position += bytes.length
    },
    patch_u32(at, value) {
      view().setUint32(at, value >>> 0, littleEndian)
    },
    write_string(value) {
      const bytes = encode_utf8(value)
      writer.u32(bytes.length)
      writer.raw(bytes)
      writer.u8(0)
    },
    write_signature(value) {
      if (!valid_signature(value)) throw new Error(`dbus: ${JSON.stringify(value)} is not a signature`)
      const bytes = ENCODER.encode(value)
      if (bytes.length > MAX_SIGNATURE_LENGTH) throw new Error('dbus: signature too long')
      writer.u8(bytes.length)
      writer.raw(bytes)
      writer.u8(0)
    },
    bytes() {
      return buffer.slice(0, position)
    },
  }
  return writer
}
export const create_reader = (bytes, littleEndian) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let position = 0
  const num = (size, align, get) => () => {
    reader.align(align)
    reader.need(size)
    const value = get(view, position, littleEndian)
    position += size
    return value
  }
  const reader = {
    littleEndian,
    get position() {
      return position
    },
    remaining() {
      return bytes.length - position
    },
    done() {
      return position >= bytes.length
    },
    align(alignment) {
      position = Math.ceil(position / alignment) * alignment
      if (position > bytes.length) throw new Error('dbus: truncated padding')
    },
    need(count) {
      if (count < 0 || position + count > bytes.length) throw new Error('dbus: truncated message')
    },
    u8() {
      reader.need(1)
      return bytes[position++]
    },
    u16: num(2, 2, (v, at, le) => v.getUint16(at, le)),
    i16: num(2, 2, (v, at, le) => v.getInt16(at, le)),
    u32: num(4, 4, (v, at, le) => v.getUint32(at, le)),
    i32: num(4, 4, (v, at, le) => v.getInt32(at, le)),
    u64: num(8, 8, (v, at, le) => narrow(v.getBigUint64(at, le))),
    i64: num(8, 8, (v, at, le) => narrow(v.getBigInt64(at, le))),
    f64: num(8, 8, (v, at, le) => v.getFloat64(at, le)),
    raw(count) {
      reader.need(count)
      const value = bytes.subarray(position, position + count)
      position += count
      return value
    },
    string() {
      const length = reader.u32()
      if (length > MAX_ARRAY_LENGTH) throw new Error('dbus: string exceeds maximum length')
      const value = reader.raw(length)
      if (reader.u8() !== 0) throw new Error('dbus: string is not NUL terminated')
      const text = decode_utf8(value)
      if (text instanceof Error) throw text
      return text
    },
    signature() {
      const length = reader.u8()
      const value = reader.raw(length)
      if (reader.u8() !== 0) throw new Error('dbus: signature is not NUL terminated')
      const text = decode_utf8(value)
      if (text instanceof Error) throw text
      if (!valid_signature(text)) throw new Error(`dbus: ${JSON.stringify(text)} is not a signature`)
      return text
    },
  }
  return reader
}
