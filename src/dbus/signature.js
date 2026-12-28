const ALIGNMENT = {
  y: 1,
  g: 1,
  n: 2,
  q: 2,
  i: 4,
  u: 4,
  b: 4,
  s: 4,
  o: 4,
  a: 4,
  h: 4,
  x: 8,
  t: 8,
  d: 8,
  '(': 8,
  '{': 8,
  v: 1,
}

const BASIC = 'ynqiuxtdbsoghv'
const DICT_KEYS = 'ynqiuxtdsogbh'

export const MAX_SIGNATURE_LENGTH = 255
export const MAX_NESTING_DEPTH = 32

export const alignment_of = (node) => {
  if (typeof node === 'string') return ALIGNMENT[node]
  if (node.array) return 4
  return 8
}

const enter_container = (depth) => {
  if (depth >= MAX_NESTING_DEPTH) throw new Error('dbus: signature nesting too deep')
  return depth + 1
}

const parse_type = (signature, at, in_array, depth) => {
  const code = signature[at]
  if (code === undefined) throw new Error('dbus: truncated signature')
  if (BASIC.includes(code)) return [code, at + 1]
  if (code === 'a') {
    const inner = enter_container(depth)
    const [element, next] = parse_type(signature, at + 1, true, inner)
    return [{ array: element }, next]
  }
  if (code === '(') return parse_struct(signature, at, depth)
  if (code === '{') {
    if (!in_array) throw new Error('dbus: dict entry outside an array')
    return parse_dict(signature, at, depth)
  }
  throw new Error(`dbus: unknown type code ${JSON.stringify(code)}`)
}

const parse_struct = (signature, at, depth) => {
  const inner = enter_container(depth)
  const fields = []
  let index = at + 1
  while (signature[index] !== ')') {
    if (index >= signature.length) throw new Error('dbus: unterminated struct')
    const [field, next] = parse_type(signature, index, false, inner)
    fields.push(field)
    index = next
  }
  if (fields.length === 0) throw new Error('dbus: empty struct')
  return [{ struct: fields }, index + 1]
}

const parse_dict = (signature, at, depth) => {
  const inner = enter_container(depth)
  const [key, after_key] = parse_type(signature, at + 1, false, inner)
  if (typeof key !== 'string' || !DICT_KEYS.includes(key)) throw new Error('dbus: dict key must be a basic type')
  const [value, after_value] = parse_type(signature, after_key, false, inner)
  if (signature[after_value] !== '}') throw new Error('dbus: unterminated dict entry')
  return [{ dict: [key, value] }, after_value + 1]
}

export const parse_signature = (signature) => {
  if (typeof signature !== 'string') throw new Error('dbus: signature must be a string')
  if (signature.length > MAX_SIGNATURE_LENGTH) throw new Error('dbus: signature too long')
  if (signature.includes('\0')) throw new Error('dbus: signature contains NUL')
  const types = []
  let index = 0
  while (index < signature.length) {
    const [type, next] = parse_type(signature, index, false, 0)
    types.push(type)
    index = next
  }
  return types
}

export const valid_signature = (signature) => {
  try {
    parse_signature(signature)
    return true
  } catch (error) {
    return false
  }
}
