import {
  SPA_TYPE_Array,
  SPA_TYPE_Bool,
  SPA_TYPE_Bytes,
  SPA_TYPE_Choice,
  SPA_TYPE_Double,
  SPA_TYPE_Fd,
  SPA_TYPE_Float,
  SPA_TYPE_Fraction,
  SPA_TYPE_Id,
  SPA_TYPE_Int,
  SPA_TYPE_Long,
  SPA_TYPE_None,
  SPA_TYPE_Object,
  SPA_TYPE_Pointer,
  SPA_TYPE_Rectangle,
  SPA_TYPE_Sequence,
  SPA_TYPE_String,
  SPA_TYPE_Struct,
} from './constants.js'
const ALIGN = 8, MAX_POD_SIZE = 1 << 20
const encoder = new TextEncoder()
const decoder = new TextDecoder()
export const align8 = (value) => (value + (ALIGN - 1)) & ~(ALIGN - 1)
const concat = (chunks) => {
  let total = 0
  for (const chunk of chunks) total += chunk.length
  const out = new Uint8Array(total)
  let at = 0
  for (const chunk of chunks) {
    out.set(chunk, at)
    at += chunk.length
  }
  return out
}
const fixed = (size, write) => (value) => {
  const bytes = new Uint8Array(size)
  write(new DataView(bytes.buffer), value)
  return bytes
}
const u32 = fixed(4, (v, value) => v.setUint32(0, value >>> 0, true))
const i32 = fixed(4, (v, value) => v.setInt32(0, value | 0, true))
const u64 = fixed(
  8,
  (v, value) =>
    v.setBigUint64(0, BigInt.asUintN(64, typeof value === 'bigint' ? value : BigInt(Math.trunc(value))), true),
)
const i64 = fixed(
  8,
  (v, value) =>
    v.setBigInt64(0, BigInt.asIntN(64, typeof value === 'bigint' ? value : BigInt(Math.trunc(value))), true),
)
const f32 = fixed(4, (v, value) => v.setFloat32(0, Number(value), true))
const f64 = fixed(8, (v, value) => v.setFloat64(0, Number(value), true))
const pad_pod = (bytes) => {
  const padded = align8(bytes.length)
  if (padded === bytes.length) return bytes
  return concat([bytes, new Uint8Array(padded - bytes.length)])
}
export const pod_from_type = (type, body) => pad_pod(concat([concat([u32(body.length), u32(type)]), body]))
export const none_pod = () => pod_from_type(SPA_TYPE_None, new Uint8Array(0))
export const bool_pod = (value) => pod_from_type(SPA_TYPE_Bool, i32(value ? 1 : 0))
export const id_pod = (value) => pod_from_type(SPA_TYPE_Id, u32(value))
export const int_pod = (value) => pod_from_type(SPA_TYPE_Int, i32(value))
export const long_pod = (value) => pod_from_type(SPA_TYPE_Long, i64(value))
export const float_pod = (value) => pod_from_type(SPA_TYPE_Float, f32(value))
export const fd_pod = (value) => pod_from_type(SPA_TYPE_Fd, i64(value))
export const string_pod = (value) => {
  if (value === null || value === undefined) return none_pod()
  const text = encoder.encode(String(value))
  const body = new Uint8Array(text.length + 1)
  body.set(text)
  return pod_from_type(SPA_TYPE_String, body)
}
const raw_values = (childType, values) =>
  concat(values.map((value) => {
    if (childType === SPA_TYPE_Id) return u32(value)
    if (childType === SPA_TYPE_Int) return i32(value)
    if (childType === SPA_TYPE_Long || childType === SPA_TYPE_Fd) return i64(value)
    if (childType === SPA_TYPE_Float) return f32(value)
    if (childType === SPA_TYPE_Double) return f64(value)
    if (childType === SPA_TYPE_Bool) return i32(value ? 1 : 0)
    return f32(value)
  }))
export const array_pod = (childType, childSize, values) =>
  pod_from_type(
    SPA_TYPE_Array,
    concat([
      u32(childSize),
      u32(childType),
      values instanceof Uint8Array ? values : raw_values(childType, values ?? []),
    ]),
  )
export const choice_pod = (choiceType, childType, childSize, values, flags = 0) =>
  pod_from_type(
    SPA_TYPE_Choice,
    concat([
      u32(choiceType),
      u32(flags),
      u32(childSize),
      u32(childType),
      values instanceof Uint8Array ? values : raw_values(childType, values ?? []),
    ]),
  )
export const struct_pod = (children) => pod_from_type(SPA_TYPE_Struct, concat(children))
export const object_pod = (object_type, object_id, props = []) => {
  const parts = [u32(object_type), u32(object_id)]
  for (const entry of props) parts.push(u32(entry.key), u32(entry.flags ?? 0), entry.value)
  return pod_from_type(SPA_TYPE_Object, concat(parts))
}
export const prop = (key, value, flags = 0) => ({ key, flags, value })
export const dict_pod = (dict = {}) => {
  const entries = dict instanceof Map ? [...dict.entries()] : Object.entries(dict ?? {})
  const items = entries.filter(([key, value]) => key !== undefined && value !== undefined && value !== null)
  const children = [int_pod(items.length)]
  for (const [key, value] of items) children.push(string_pod(String(key)), string_pod(String(value)))
  return struct_pod(children)
}
export const params_pod = (params = []) => {
  const children = [int_pod(params.length)]
  for (const param of params) children.push(id_pod(param.id), int_pod(param.flags ?? 0))
  return struct_pod(children)
}
const malformed = (message) => new Error(`spa pod: ${message}`)
const read_i64_number = (view, at) => {
  const value = view.getBigInt64(at, true)
  const safe = BigInt(Number.MAX_SAFE_INTEGER)
  return value > safe || value < -safe ? value : Number(value)
}
const read_value = (view, at, type) => {
  if (type === SPA_TYPE_Bool) return view.getInt32(at, true) !== 0
  if (type === SPA_TYPE_Id) return view.getUint32(at, true)
  if (type === SPA_TYPE_Int) return view.getInt32(at, true)
  if (type === SPA_TYPE_Long || type === SPA_TYPE_Fd) return read_i64_number(view, at)
  if (type === SPA_TYPE_Float) return view.getFloat32(at, true)
  if (type === SPA_TYPE_Double) return view.getFloat64(at, true)
  if (type === SPA_TYPE_Rectangle) return { width: view.getUint32(at, true), height: view.getUint32(at + 4, true) }
  if (type === SPA_TYPE_Fraction) return { num: view.getUint32(at, true), denom: view.getUint32(at + 4, true) }
  return null
}
const value_size = (type) => {
  if (type === SPA_TYPE_Bool || type === SPA_TYPE_Id || type === SPA_TYPE_Int || type === SPA_TYPE_Float) return 4
  if (
    type === SPA_TYPE_Long || type === SPA_TYPE_Double || type === SPA_TYPE_Fd ||
    type === SPA_TYPE_Rectangle || type === SPA_TYPE_Fraction
  ) return 8
  return 0
}
const parse_struct = (bytes, view, start, size) => {
  const children = []
  let at = start
  const end = start + size
  while (at < end) {
    const child = parse_at(bytes, at)
    if (child instanceof Error) return child
    children.push(child)
    const next = Math.max(align8(at + 8 + child.size), at + 8)
    if (next > end) return malformed('struct child overflows parent')
    at = next
  }
  return children
}
const parse_object = (bytes, view, start, size) => {
  if (size < 8) return malformed('object body too small')
  const object_type = view.getUint32(start, true)
  const object_id = view.getUint32(start + 4, true)
  const props = []
  let at = start + 8
  const end = start + size
  while (at < end) {
    if (at + 8 > end) return malformed('object property header truncated')
    const key = view.getUint32(at, true)
    const flags = view.getUint32(at + 4, true)
    const value = parse_at(bytes, at + 8)
    if (value instanceof Error) return value
    props.push({ key, flags, value })
    const next = align8(at + 8 + 8 + value.size)
    if (next > end) return malformed('object property overflows parent')
    at = next
  }
  return { object_type, object_id, props }
}
const parse_elements = (view, start, size, headerSize, childSize, childType, message) => {
  if (childSize === 0) return { values: [] }
  const count = Math.floor((size - headerSize) / childSize)
  const data_start = start + headerSize
  const expected = value_size(childType)
  const values = []
  for (let index = 0; index < count; index += 1) {
    const at = data_start + index * childSize
    if (expected > 0 && childSize < expected) return malformed(message)
    values.push(expected > 0 ? read_value(view, at, childType) : null)
  }
  return { values }
}
const parse_array = (bytes, view, start, size) => {
  if (size < 8) return malformed('array body too small')
  const child_size = view.getUint32(start, true)
  const child_type = view.getUint32(start + 4, true)
  const parsed = parse_elements(view, start, size, 8, child_size, child_type, 'array element too small')
  return parsed instanceof Error ? parsed : { child_size, child_type, ...parsed }
}
const parse_choice = (bytes, view, start, size) => {
  if (size < 16) return malformed('choice body too small')
  const choice_type = view.getUint32(start, true)
  const flags = view.getUint32(start + 4, true)
  const child_size = view.getUint32(start + 8, true)
  const child_type = view.getUint32(start + 12, true)
  const parsed = parse_elements(view, start, size, 16, child_size, child_type, 'choice value too small')
  return parsed instanceof Error ? parsed : { choice_type, flags, child_size, child_type, ...parsed }
}
const scalar_checks = Object.freeze({
  [SPA_TYPE_Bool]: [4, 'bool'],
  [SPA_TYPE_Id]: [4, 'id'],
  [SPA_TYPE_Int]: [4, 'int'],
  [SPA_TYPE_Long]: [8, 'long'],
  [SPA_TYPE_Fd]: [8, 'fd'],
  [SPA_TYPE_Float]: [4, 'float'],
  [SPA_TYPE_Double]: [8, 'double'],
})
const parse_at = (bytes, offset) => {
  if (offset < 0 || offset + 8 > bytes.length) return malformed('truncated header')
  const header = new DataView(bytes.buffer, bytes.byteOffset + offset, 8)
  const size = header.getUint32(0, true)
  const type = header.getUint32(4, true)
  if (size >= MAX_POD_SIZE) return malformed('pod too large')
  const body_start = offset + 8
  const body_end = body_start + size
  if (body_end > bytes.length) return malformed('truncated body')
  const full = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const base = { type, size, offset, raw: bytes.slice(offset, body_end), padded: align8(8 + size) }
  if (type === SPA_TYPE_None) return { ...base, value: null }
  const check = scalar_checks[type]
  if (check !== undefined) {
    if (size < check[0]) return malformed(`${check[1]} body too small`)
    return { ...base, value: read_value(full, body_start, type) }
  }
  if (type === SPA_TYPE_String) {
    if (size < 1 || bytes[body_end - 1] !== 0) return malformed('string is not nul terminated')
    return { ...base, value: decoder.decode(bytes.subarray(body_start, body_end - 1)) }
  }
  if (type === SPA_TYPE_Bytes) return { ...base, value: bytes.slice(body_start, body_end) }
  if (type === SPA_TYPE_Rectangle || type === SPA_TYPE_Fraction) {
    if (size < 8) return malformed('rectangle body too small')
    return { ...base, value: read_value(full, body_start, type) }
  }
  const nested = {
    [SPA_TYPE_Struct]: () => {
      const children = parse_struct(bytes, full, body_start, size)
      return children instanceof Error ? children : { children }
    },
    [SPA_TYPE_Object]: () => parse_object(bytes, full, body_start, size),
    [SPA_TYPE_Array]: () => parse_array(bytes, full, body_start, size),
    [SPA_TYPE_Choice]: () => parse_choice(bytes, full, body_start, size),
  }
  if (nested[type] !== undefined) {
    const parsed = nested[type]()
    if (parsed instanceof Error) return parsed
    return { ...base, ...parsed }
  }
  if (type === SPA_TYPE_Pointer) {
    if (size < 16) return malformed('pointer body too small')
    return { ...base, pointer_type: full.getUint32(body_start, true), value: read_i64_number(full, body_start + 8) }
  }
  if (type === SPA_TYPE_Sequence) {
    if (size < 8) return malformed('sequence body too small')
    return { ...base, unit: full.getUint32(body_start, true), children: [] }
  }
  return base
}
export const parse_pod = (bytes, offset = 0) => {
  if (!(bytes instanceof Uint8Array)) return malformed('expected a Uint8Array')
  if (!Number.isInteger(offset) || offset < 0) return malformed('invalid offset')
  if (offset + 8 > bytes.length) return malformed('truncated header')
  const pod = parse_at(bytes, offset)
  if (pod instanceof Error) return pod
  return { ...pod, padded_bytes: bytes.slice(offset, Math.min(bytes.length, offset + align8(8 + pod.size))) }
}
export const parse_pods = (bytes) => {
  if (!(bytes instanceof Uint8Array)) return malformed('expected a Uint8Array')
  const pods = []
  let at = 0
  while (at + 8 <= bytes.length) {
    const pod = parse_at(bytes, at)
    if (pod instanceof Error) return pod
    pods.push({ ...pod, padded_bytes: bytes.slice(at, Math.min(bytes.length, at + align8(8 + pod.size))) })
    const next = align8(at + 8 + pod.size)
    if (next <= at) return malformed('no progress')
    at = next
  }
  return pods
}
export const pod_bytes = (pod) => {
  if (pod instanceof Uint8Array) return pod
  if (pod.padded_bytes instanceof Uint8Array) return pod.padded_bytes
  return pad_pod(pod.raw ?? new Uint8Array(0))
}
export const pod_first_value = (pod) => {
  if (pod === null || pod === undefined) return null
  if (pod.type === SPA_TYPE_Choice) return pod.values[0] ?? null
  if (pod.type === SPA_TYPE_Array) return pod.values
  if (pod.type === SPA_TYPE_None) return null
  return pod.value
}
export const pod_prop = (pod, key) => {
  if (pod === null || pod === undefined || !Array.isArray(pod.props)) return null
  const match = pod.props.find((entry) => entry.key === key)
  return match === undefined ? null : match.value
}
export const pod_prop_value = (pod, key) => pod_first_value(pod_prop(pod, key))
export const pod_get_dict = (pod) => {
  if (pod === null || pod === undefined || !Array.isArray(pod.children)) return {}
  const children = pod.children
  if (children.length === 0) return {}
  const count = pod_first_value(children[0])
  const dict = {}
  let at = 1
  for (let index = 0; index < count && at + 1 < children.length; index += 1) {
    const key = pod_first_value(children[at])
    const value = pod_first_value(children[at + 1])
    if (typeof key === 'string') dict[key] = value === null ? '' : String(value)
    at += 2
  }
  return dict
}
export const is_none_pod = (pod) => pod === null || pod === undefined || pod.type === SPA_TYPE_None
