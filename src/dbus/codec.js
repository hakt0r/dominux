import { alignment_of, parse_signature, valid_signature } from './signature.js'
import { create_reader, create_writer } from './wire.js'

export { parse_signature, valid_signature }

const as_error = (error) => (error instanceof Error ? error : new Error(String(error)))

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

const write_basic = (writer, code, value) => {
  switch (code) {
    case 'y': return writer.u8(value)
    case 'n': return writer.i16(value)
    case 'q': return writer.u16(value)
    case 'i': return writer.i32(value)
    case 'u': return writer.u32(value)
    case 'x': return writer.i64(value)
    case 't': return writer.u64(value)
    case 'd': return writer.f64(value)
    case 'b': return writer.u32(value ? 1 : 0)
    case 's':
    case 'o': return writer.write_string(String(value))
    case 'g':
      if (!valid_signature(value)) throw new Error(`dbus: ${JSON.stringify(value)} is not a signature`)
      return writer.write_signature(value)
    case 'h': return writer.u32(value)
    case 'v': return write_variant(writer, value)
    default: throw new Error(`dbus: unsupported type ${code}`)
  }
}

const write_variant = (writer, variant) => {
  const { signature, value } = variant ?? {}
  const types = parse_signature(signature)
  if (types.length !== 1) throw new Error('dbus: a variant holds exactly one complete type')
  writer.write_signature(signature)
  write_value(writer, types[0], value)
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

const write_struct = (writer, fields, value) => {
  writer.align(8)
  fields.forEach((field, index) => write_value(writer, field, value[index]))
}

const write_dict = (writer, [key, value], entry) => {
  writer.align(8)
  write_value(writer, key, entry[0])
  write_value(writer, value, entry[1])
}

const write_value = (writer, node, value) => {
  if (typeof node === 'string') return write_basic(writer, node, value)
  if (node.array) return write_array(writer, node.array, value)
  if (node.struct) return write_struct(writer, node.struct, value)
  return write_dict(writer, node.dict, value)
}

const read_variant = (reader) => {
  const signature = reader.signature()
  const types = parse_signature(signature)
  if (types.length !== 1) throw new Error('dbus: a variant holds exactly one complete type')
  return { signature, value: read_value(reader, types[0]) }
}

const read_array = (reader, element) => {
  const length = reader.u32()
  reader.align(alignment_of(element))
  if (element === 'y') return reader.raw(length).slice()
  const start = reader.position
  const items = []
  while (reader.position - start < length) items.push(read_value(reader, element))
  if (reader.position - start !== length) throw new Error('dbus: array length mismatch')
  return element.dict ? new Map(items) : items
}

const read_struct = (reader, fields) => {
  reader.align(8)
  return fields.map((field) => read_value(reader, field))
}

const read_dict = (reader, [key, value]) => {
  reader.align(8)
  return [read_value(reader, key), read_value(reader, value)]
}

const read_basic = (reader, code) => {
  switch (code) {
    case 'y': return reader.u8()
    case 'n': return reader.i16()
    case 'q': return reader.u16()
    case 'i': return reader.i32()
    case 'u': return reader.u32()
    case 'x': return reader.i64()
    case 't': return reader.u64()
    case 'd': return reader.f64()
    case 'b': return reader.u32() !== 0
    case 's':
    case 'o': return reader.string()
    case 'g': return reader.signature()
    case 'h': return reader.u32()
    case 'v': return read_variant(reader)
    default: throw new Error(`dbus: unsupported type ${code}`)
  }
}

const read_value = (reader, node) => {
  if (typeof node === 'string') return read_basic(reader, node)
  if (node.array) return read_array(reader, node.array)
  if (node.struct) return read_struct(reader, node.struct)
  return read_dict(reader, node.dict)
}

const decode_types = (types, bytes, littleEndian) => {
  if (!(bytes instanceof Uint8Array)) return new Error('dbus: expected a Uint8Array')
  try {
    const reader = create_reader(bytes, littleEndian)
    return types.map((type) => read_value(reader, type))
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

export const decode_body = (signature, bytes, littleEndian = true) => {
  const types = parse_signature(signature)
  return decode_types(types, bytes, littleEndian)
}

export const decode_array_body = (signature, bytes, littleEndian = true) => {
  const types = parse_signature(signature)
  if (types.length !== 1) throw new Error('dbus: array body needs one complete type')
  try {
    const reader = create_reader(bytes, littleEndian)
    const values = []
    while (!reader.done()) values.push(read_value(reader, types[0]))
    return values
  } catch (error) {
    return as_error(error)
  }
}
