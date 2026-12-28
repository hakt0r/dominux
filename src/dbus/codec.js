import { as_error } from '../async.js'
import { alignment_of, MAX_NESTING_DEPTH, parse_signature, valid_signature } from './signature.js'
import { validate_object_path } from './validate.js'
import { create_reader, create_writer, MAX_ARRAY_LENGTH } from './wire.js'
export { parse_signature, valid_signature }
const enter = (depth) => {
  if (depth >= MAX_NESTING_DEPTH) throw new Error('dbus: container nesting too deep')
  return depth + 1
}
const to_byte_array = (value) => {
  if (value instanceof Uint8Array) return value
  if (Array.isArray(value)) return Uint8Array.from(value)
  throw new Error('dbus: ay expects a Uint8Array or an array of bytes')
}
const dict_entries = (value) => {
  if (value instanceof Map) return [...value.entries()]
  if (Array.isArray(value)) return value
  throw new Error('dbus: a{..} expects a Map')
}
const checked_path = (value) => {
  const path = String(value)
  const error = validate_object_path(path)
  if (error instanceof Error) throw error
  return path
}
const NUMBER_METHODS = Object.freeze({
  y: 'u8',
  n: 'i16',
  q: 'u16',
  i: 'i32',
  u: 'u32',
  x: 'i64',
  t: 'u64',
  d: 'f64',
  h: 'u32',
})
const write_variant = (writer, variant) => {
  const { signature, value } = variant ?? {}
  const types = parse_signature(signature)
  if (types.length !== 1) throw new Error('dbus: a variant holds exactly one complete type')
  writer.write_signature(signature)
  write_value(writer, types[0], value)
}
const write_basic = (writer, code, value) => {
  if (code in NUMBER_METHODS) return writer[NUMBER_METHODS[code]](value)
  if (code === 'b') return writer.u32(value ? 1 : 0)
  if (code === 's') return writer.write_string(String(value))
  if (code === 'o') return writer.write_string(checked_path(value))
  if (code === 'g') return writer.write_signature(value)
  if (code === 'v') return write_variant(writer, value)
  throw new Error(`dbus: unsupported type ${code}`)
}
const write_array = (writer, element, value) => {
  writer.align(4)
  const length_at = writer.position
  writer.u32(0)
  if (element === 'y') {
    const bytes = to_byte_array(value)
    writer.patch_u32(length_at, bytes.length)
    writer.raw(bytes)
    return
  }
  writer.align(alignment_of(element))
  const start = writer.position
  for (const item of element.dict ? dict_entries(value) : value) write_value(writer, element, item)
  writer.patch_u32(length_at, writer.position - start)
}
const write_value = (writer, node, value) => {
  if (typeof node === 'string') return write_basic(writer, node, value)
  if (node.array) return write_array(writer, node.array, value)
  writer.align(8)
  if (node.struct) return node.struct.forEach((field, index) => write_value(writer, field, value[index]))
  write_value(writer, node.dict[0], value[0])
  write_value(writer, node.dict[1], value[1])
}
const read_variant = (reader, depth) => {
  const inner = enter(depth)
  const signature = reader.signature()
  const types = parse_signature(signature)
  if (types.length !== 1) throw new Error('dbus: a variant holds exactly one complete type')
  return { signature, value: read_value(reader, types[0], inner) }
}
const read_array = (reader, element, depth) => {
  const inner = enter(depth)
  const length = reader.u32()
  if (length > MAX_ARRAY_LENGTH) throw new Error('dbus: array exceeds maximum length')
  reader.align(alignment_of(element))
  if (element === 'y') return reader.raw(length).slice()
  const start = reader.position
  reader.need(length)
  const items = []
  while (reader.position - start < length) items.push(read_value(reader, element, inner))
  if (reader.position - start !== length) throw new Error('dbus: array length mismatch')
  return element.dict ? new Map(items) : items
}
const read_basic = (reader, code, depth) => {
  if (code in NUMBER_METHODS) return reader[NUMBER_METHODS[code]]()
  if (code === 's') return reader.string()
  if (code === 'g') return reader.signature()
  if (code === 'b') {
    const value = reader.u32()
    if (value > 1) throw new Error('dbus: boolean must be 0 or 1')
    return value === 1
  }
  if (code === 'o') return checked_path(reader.string())
  if (code === 'v') return read_variant(reader, depth)
  throw new Error(`dbus: unsupported type ${code}`)
}
const read_value = (reader, node, depth) => {
  if (typeof node === 'string') return read_basic(reader, node, depth)
  if (node.array) return read_array(reader, node.array, depth)
  const inner = enter(depth)
  reader.align(8)
  if (node.struct) return node.struct.map((field) => read_value(reader, field, inner))
  return [read_value(reader, node.dict[0], inner), read_value(reader, node.dict[1], inner)]
}
const decode_types = (types, bytes, littleEndian) => {
  if (!(bytes instanceof Uint8Array)) return new Error('dbus: expected a Uint8Array')
  try {
    const reader = create_reader(bytes, littleEndian)
    const values = types.map((type) => read_value(reader, type, 0))
    if (!reader.done()) throw new Error('dbus: trailing bytes after value')
    return values
  } catch (error) {
    return as_error(error)
  }
}
export const encode_value = (signature, value, littleEndian = true) => {
  const types = parse_signature(signature)
  if (types.length !== 1) throw new Error('dbus: encode_value needs one complete type')
  const writer = create_writer(littleEndian)
  write_value(writer, types[0], value)
  return writer.bytes()
}
export const decode_value = (signature, bytes, littleEndian = true) => {
  const types = parse_signature(signature)
  if (types.length !== 1) throw new Error('dbus: decode_value needs one complete type')
  const values = decode_types(types, bytes, littleEndian)
  return values instanceof Error ? values : values[0]
}
export const encode_body = (signature, body, littleEndian = true) => {
  const types = parse_signature(signature)
  const values = body ?? []
  const writer = create_writer(littleEndian)
  types.forEach((type, index) => write_value(writer, type, values[index]))
  return writer.bytes()
}
export const decode_body = (signature, bytes, littleEndian = true) =>
  decode_types(parse_signature(signature), bytes, littleEndian)
const decode_repeated = (signature, bytes, littleEndian, with_entries) => {
  const types = parse_signature(signature)
  if (types.length !== 1) throw new Error('dbus: array body needs one complete type')
  if (!(bytes instanceof Uint8Array)) return new Error('dbus: expected a Uint8Array')
  try {
    const reader = create_reader(bytes, littleEndian)
    const values = []
    while (!reader.done()) {
      reader.align(alignment_of(types[0]))
      const start = reader.position
      const value = read_value(reader, types[0], 0)
      const end = reader.position
      values.push(with_entries ? { value, start, end, raw: bytes.subarray(start, end) } : value)
    }
    return values
  } catch (error) {
    return as_error(error)
  }
}
export const decode_array_body = (signature, bytes, littleEndian = true) =>
  decode_repeated(signature, bytes, littleEndian, false)
export const decode_array_entries = (signature, bytes, littleEndian = true) =>
  decode_repeated(signature, bytes, littleEndian, true)
const check_fd_index = (
  value,
  count,
) => (Number.isInteger(value) && value >= 0 && value < count
  ? null
  : new Error(`dbus: unix fd index ${String(value)} out of range for ${count} received fds`))
const visit_value_fds = (node, value, count) => {
  if (typeof node === 'string') {
    if (node === 'h') return check_fd_index(value, count)
    if (node !== 'v' || value === null || typeof value !== 'object' || typeof value.signature !== 'string') return null
    const inner = parse_signature(value.signature)
    return inner.length === 1 ? visit_value_fds(inner[0], value.value, count) : null
  }
  if (node.array) {
    if (node.array === 'y' || value === null || typeof value !== 'object') return null
    const items = node.array.dict ? (value instanceof Map ? [...value.entries()] : value) : value
    for (const item of items) {
      const pairs = node.array.dict
        ? [[node.array.dict[0], item[0]], [node.array.dict[1], item[1]]]
        : [[node.array, item]]
      for (const [type, item_value] of pairs) {
        const error = visit_value_fds(type, item_value, count)
        if (error instanceof Error) return error
      }
    }
    return null
  }
  const fields = node.struct ?? node.dict
  if (!Array.isArray(fields) || !Array.isArray(value)) return null
  for (let index = 0; index < fields.length; index += 1) {
    const error = visit_value_fds(fields[index], value[index], count)
    if (error instanceof Error) return error
  }
  return null
}
export const validate_body_fds = (signature, body, count) => {
  let types
  try {
    types = parse_signature(signature ?? '')
  } catch (error) {
    return as_error(error)
  }
  for (let index = 0; index < types.length; index += 1) {
    const error = visit_value_fds(types[index], body?.[index], count)
    if (error instanceof Error) return error
  }
  return null
}
