// pod — pure SPA pod encoder/parser matching spa/pod/builder.h and parser.h.

import {
  SPA_TYPE_None,
  SPA_TYPE_Bool,
  SPA_TYPE_Id,
  SPA_TYPE_Int,
  SPA_TYPE_Long,
  SPA_TYPE_Float,
  SPA_TYPE_Double,
  SPA_TYPE_String,
  SPA_TYPE_Bytes,
  SPA_TYPE_Rectangle,
  SPA_TYPE_Fraction,
  SPA_TYPE_Array,
  SPA_TYPE_Struct,
  SPA_TYPE_Object,
  SPA_TYPE_Sequence,
  SPA_TYPE_Pointer,
  SPA_TYPE_Fd,
  SPA_TYPE_Choice,
  SPA_CHOICE_None,
} from './constants.js'

const ALIGN = 8
const MAX_POD_SIZE = 1 << 20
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

const u32 = (value) => {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setUint32(0, value >>> 0, true)
  return bytes
}

const i32 = (value) => {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setInt32(0, value | 0, true)
  return bytes
}

const u64 = (value) => {
  const bytes = new Uint8Array(8)
  const view = new DataView(bytes.buffer)
  view.setBigUint64(0, BigInt.asUintN(64, typeof value === 'bigint' ? value : BigInt(Math.trunc(value))), true)
  return bytes
}

const i64 = (value) => {
  const bytes = new Uint8Array(8)
  const view = new DataView(bytes.buffer)
  view.setBigInt64(0, BigInt.asIntN(64, typeof value === 'bigint' ? value : BigInt(Math.trunc(value))), true)
  return bytes
}

const f32 = (value) => {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setFloat32(0, Number(value), true)
  return bytes
}

const f64 = (value) => {
  const bytes = new Uint8Array(8)
  new DataView(bytes.buffer).setFloat64(0, Number(value), true)
  return bytes
}

const pad_pod = (bytes) => {
  const padded = align8(bytes.length)
  if (padded === bytes.length) return bytes
  return concat([bytes, new Uint8Array(padded - bytes.length)])
}

export const pod_from_type = (type, body) => {
  const head = concat([u32(body.length), u32(type)])
  return pad_pod(concat([head, body]))
}

export const none_pod = () => pod_from_type(SPA_TYPE_None, new Uint8Array(0))
export const bool_pod = (value) => pod_from_type(SPA_TYPE_Bool, i32(value ? 1 : 0))
export const id_pod = (value) => pod_from_type(SPA_TYPE_Id, u32(value))
export const int_pod = (value) => pod_from_type(SPA_TYPE_Int, i32(value))
export const long_pod = (value) => pod_from_type(SPA_TYPE_Long, i64(value))
export const float_pod = (value) => pod_from_type(SPA_TYPE_Float, f32(value))
export const double_pod = (value) => pod_from_type(SPA_TYPE_Double, f64(value))
export const fd_pod = (value) => pod_from_type(SPA_TYPE_Fd, i64(value))
export const rectangle_pod = (width, height) => pod_from_type(SPA_TYPE_Rectangle, concat([u32(width), u32(height)]))
export const fraction_pod = (num, denom) => pod_from_type(SPA_TYPE_Fraction, concat([u32(num), u32(denom)]))

export const string_pod = (value) => {
  if (value === null || value === undefined) return none_pod()
  const text = encoder.encode(String(value))
  const body = new Uint8Array(text.length + 1)
  body.set(text)
  return pod_from_type(SPA_TYPE_String, body)
}

export const bytes_pod = (value) => {
  const body = value instanceof Uint8Array ? value : new Uint8Array(value ?? 0)
  return pod_from_type(SPA_TYPE_Bytes, body)
}

export const pointer_pod = (type, pointer = 0) =>
  pod_from_type(SPA_TYPE_Pointer, concat([u32(type), u32(0), u64(pointer)]))

const raw_values = (childType, values) => {
  const out = []
  for (const value of values) {
    if (childType === SPA_TYPE_Id) out.push(u32(value))
    else if (childType === SPA_TYPE_Int) out.push(i32(value))
    else if (childType === SPA_TYPE_Long) out.push(i64(value))
    else if (childType === SPA_TYPE_Float) out.push(f32(value))
    else if (childType === SPA_TYPE_Double) out.push(f64(value))
    else if (childType === SPA_TYPE_Bool) out.push(i32(value ? 1 : 0))
    else if (childType === SPA_TYPE_Fd) out.push(i64(value))
    else out.push(f32(value))
  }
  return concat(out)
}

export const array_pod = (childType, childSize, values) => {
  const data = values instanceof Uint8Array ? values : raw_values(childType, values ?? [])
  const body = concat([u32(childSize), u32(childType), data])
  return pod_from_type(SPA_TYPE_Array, body)
}

export const choice_pod = (choiceType, childType, childSize, values, flags = 0) => {
  const data = values instanceof Uint8Array ? values : raw_values(childType, values ?? [])
  const body = concat([u32(choiceType), u32(flags), u32(childSize), u32(childType), data])
  return pod_from_type(SPA_TYPE_Choice, body)
}

export const struct_pod = (children) => pod_from_type(SPA_TYPE_Struct, concat(children))

export const object_pod = (object_type, object_id, props = []) => {
  const parts = [u32(object_type), u32(object_id)]
  for (const prop of props) {
    parts.push(u32(prop.key), u32(prop.flags ?? 0), prop.value)
  }
  return pod_from_type(SPA_TYPE_Object, concat(parts))
}

export const prop = (key, value, flags = 0) => ({ key, flags, value })

export const dict_pod = (dict = {}) => {
  const entries = dict instanceof Map ? [...dict.entries()] : Object.entries(dict ?? {})
  const items = entries.filter(([key, value]) => key !== undefined && value !== undefined && value !== null)
  const children = [int_pod(items.length)]
  for (const [key, value] of items) {
    children.push(string_pod(String(key)), string_pod(String(value)))
  }
  return struct_pod(children)
}

export const params_pod = (params = []) => {
  const children = [int_pod(params.length)]
  for (const param of params) {
    children.push(id_pod(param.id), int_pod(param.flags ?? 0))
  }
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
  if (type === SPA_TYPE_Long || type === SPA_TYPE_Double || type === SPA_TYPE_Fd ||
    type === SPA_TYPE_Rectangle || type === SPA_TYPE_Fraction) return 8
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

const parse_array = (bytes, view, start, size) => {
  if (size < 8) return malformed('array body too small')
  const child_size = view.getUint32(start, true)
  const child_type = view.getUint32(start + 4, true)
  if (child_size === 0) return { child_size, child_type, values: [] }
  const count = Math.floor((size - 8) / child_size)
  const data_start = start + 8
  const values = []
  for (let index = 0; index < count; index += 1) {
    const at = data_start + index * child_size
    const expected = value_size(child_type)
    if (expected > 0 && child_size < expected) return malformed('array element too small')
    values.push(expected > 0 ? read_value(view, at, child_type) : null)
  }
  return { child_size, child_type, values }
}

const parse_choice = (bytes, view, start, size) => {
  if (size < 16) return malformed('choice body too small')
  const choice_type = view.getUint32(start, true)
  const flags = view.getUint32(start + 4, true)
  const child_size = view.getUint32(start + 8, true)
  const child_type = view.getUint32(start + 12, true)
  if (child_size === 0) return { choice_type, flags, child_size, child_type, values: [] }
  const count = Math.floor((size - 16) / child_size)
  const data_start = start + 16
  const values = []
  for (let index = 0; index < count; index += 1) {
    const at = data_start + index * child_size
    const expected = value_size(child_type)
    if (expected > 0 && child_size < expected) return malformed('choice value too small')
    values.push(expected > 0 ? read_value(view, at, child_type) : null)
  }
  return { choice_type, flags, child_size, child_type, values }
}

const parse_at = (bytes, offset) => {
  if (offset < 0 || offset + 8 > bytes.length) return malformed('truncated header')
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 8)
  const size = view.getUint32(0, true)
  const type = view.getUint32(4, true)
  if (size >= MAX_POD_SIZE) return malformed('pod too large')
  const body_start = offset + 8
  const body_end = body_start + size
  if (body_end > bytes.length) return malformed('truncated body')
  const full = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const raw = bytes.slice(offset, body_end)
  const padded = align8(8 + size)
  const base = { type, size, offset, raw, padded }
  if (type === SPA_TYPE_None) return { ...base, value: null }
  if (type === SPA_TYPE_Bool) {
    if (size < 4) return malformed('bool body too small')
    return { ...base, value: full.getInt32(body_start, true) !== 0 }
  }
  if (type === SPA_TYPE_Id) {
    if (size < 4) return malformed('id body too small')
    return { ...base, value: full.getUint32(body_start, true) }
  }
  if (type === SPA_TYPE_Int) {
    if (size < 4) return malformed('int body too small')
    return { ...base, value: full.getInt32(body_start, true) }
  }
  if (type === SPA_TYPE_Long || type === SPA_TYPE_Fd) {
    if (size < 8) return malformed('long body too small')
    return { ...base, value: read_i64_number(full, body_start) }
  }
  if (type === SPA_TYPE_Float) {
    if (size < 4) return malformed('float body too small')
    return { ...base, value: full.getFloat32(body_start, true) }
  }
  if (type === SPA_TYPE_Double) {
    if (size < 8) return malformed('double body too small')
    return { ...base, value: full.getFloat64(body_start, true) }
  }
  if (type === SPA_TYPE_String) {
    if (size < 1 || bytes[body_end - 1] !== 0) return malformed('string is not nul terminated')
    return { ...base, value: decoder.decode(bytes.subarray(body_start, body_end - 1)) }
  }
  if (type === SPA_TYPE_Bytes) {
    return { ...base, value: bytes.slice(body_start, body_end) }
  }
  if (type === SPA_TYPE_Rectangle || type === SPA_TYPE_Fraction) {
    if (size < 8) return malformed('rectangle body too small')
    return { ...base, value: read_value(full, body_start, type) }
  }
  if (type === SPA_TYPE_Struct) {
    const children = parse_struct(bytes, full, body_start, size)
    if (children instanceof Error) return children
    return { ...base, children }
  }
  if (type === SPA_TYPE_Object) {
    const parsed = parse_object(bytes, full, body_start, size)
    if (parsed instanceof Error) return parsed
    return { ...base, ...parsed }
  }
  if (type === SPA_TYPE_Array) {
    const parsed = parse_array(bytes, full, body_start, size)
    if (parsed instanceof Error) return parsed
    return { ...base, ...parsed }
  }
  if (type === SPA_TYPE_Choice) {
    const parsed = parse_choice(bytes, full, body_start, size)
    if (parsed instanceof Error) return parsed
    return { ...base, ...parsed }
  }
  if (type === SPA_TYPE_Pointer) {
    if (size < 16) return malformed('pointer body too small')
    return {
      ...base,
      pointer_type: full.getUint32(body_start, true),
      value: read_i64_number(full, body_start + 8),
    }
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

export const pod_get_params = (pod) => {
  if (pod === null || pod === undefined || !Array.isArray(pod.children)) return []
  const children = pod.children
  if (children.length === 0) return []
  const count = pod_first_value(children[0])
  const params = []
  let at = 1
  for (let index = 0; index < count && at + 1 < children.length; index += 1) {
    params.push({ id: pod_first_value(children[at]), flags: pod_first_value(children[at + 1]) ?? 0 })
    at += 2
  }
  return params
}

export const pod_get_values = (pod) => {
  if (pod === null || pod === undefined) return []
  if (pod.type === SPA_TYPE_Array || pod.type === SPA_TYPE_Choice) return [...pod.values]
  return [pod_first_value(pod)]
}

export const choice_type_of = (pod) => (pod?.type === SPA_TYPE_Choice ? pod.choice_type : SPA_CHOICE_None)
export const is_none_pod = (pod) => pod === null || pod === undefined || pod.type === SPA_TYPE_None
