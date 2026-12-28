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
      buffer[position] = value & 0xff
      position += 1
    },
    u16(value) {
      writer.align(2)
      ensure(2)
      view().setUint16(position, value, littleEndian)
      position += 2
    },
    i16(value) {
      writer.align(2)
      ensure(2)
      view().setInt16(position, value, littleEndian)
      position += 2
    },
    u32(value) {
      writer.align(4)
      ensure(4)
      view().setUint32(position, value >>> 0, littleEndian)
      position += 4
    },
    i32(value) {
      writer.align(4)
      ensure(4)
      view().setInt32(position, value | 0, littleEndian)
      position += 4
    },
    u64(value) {
      writer.align(8)
      ensure(8)
      view().setBigUint64(position, to_bigint(value), littleEndian)
      position += 8
    },
    i64(value) {
      writer.align(8)
      ensure(8)
      view().setBigInt64(position, to_bigint(value), littleEndian)
      position += 8
    },
    f64(value) {
      writer.align(8)
      ensure(8)
      view().setFloat64(position, value, littleEndian)
      position += 8
    },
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
    u16() {
      reader.align(2)
      reader.need(2)
      const value = view.getUint16(position, littleEndian)
      position += 2
      return value
    },
    i16() {
      reader.align(2)
      reader.need(2)
      const value = view.getInt16(position, littleEndian)
      position += 2
      return value
    },
    u32() {
      reader.align(4)
      reader.need(4)
      const value = view.getUint32(position, littleEndian)
      position += 4
      return value
    },
    i32() {
      reader.align(4)
      reader.need(4)
      const value = view.getInt32(position, littleEndian)
      position += 4
      return value
    },
    u64() {
      reader.align(8)
      reader.need(8)
      const value = view.getBigUint64(position, littleEndian)
      position += 8
      return narrow(value)
    },
    i64() {
      reader.align(8)
      reader.need(8)
      const value = view.getBigInt64(position, littleEndian)
      position += 8
      return narrow(value)
    },
    f64() {
      reader.align(8)
      reader.need(8)
      const value = view.getFloat64(position, littleEndian)
      position += 8
      return value
    },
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
