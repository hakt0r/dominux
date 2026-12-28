import {
  validate_bus_name,
  validate_bus_namespace,
  validate_interface_name,
  validate_member_name,
  validate_object_path,
} from './validate.js'
const TYPE_VALUES = Object.freeze(['signal', 'method_call', 'method_return', 'error'])
const CANONICAL_KEYS = Object.freeze([
  'type',
  'sender',
  'interface',
  'member',
  'path',
  'path_namespace',
  'destination',
  ...Array.from({ length: 64 }, (_, index) => `arg${index}`),
  'arg0namespace',
  'eavesdrop',
])
const STATIC_KEYS = new Set([
  'type',
  'sender',
  'interface',
  'member',
  'path',
  'path_namespace',
  'destination',
  'arg0namespace',
  'eavesdrop',
])
const KEY_CHARS = /[A-Za-z0-9_]/
const SPACE = /\s/
const ARG_KEY = /^arg(0|[1-9][0-9]?)$/
const invalid_rule = (reason) => new Error(`dbus: invalid match rule: ${reason}`)
const quote_value = (value) => `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
const check_key = (key) => {
  if (STATIC_KEYS.has(key)) return null
  if (!ARG_KEY.test(key)) return invalid_rule(`unknown key ${JSON.stringify(key)}`)
  return Number(key.slice(3)) > 63 ? invalid_rule(`argument index out of range in ${JSON.stringify(key)}`) : null
}
const failed = (validator, value) => {
  const error = validator(value)
  return error instanceof Error ? invalid_rule(error.message) : null
}
const VALIDATORS = Object.freeze({
  sender: validate_bus_name,
  destination: validate_bus_name,
  interface: validate_interface_name,
  member: validate_member_name,
  path: validate_object_path,
  path_namespace: validate_object_path,
  arg0namespace: validate_bus_namespace,
})
const check_value = (key, value) => {
  if (key === 'type') return TYPE_VALUES.includes(value) ? null : invalid_rule(`invalid type ${JSON.stringify(value)}`)
  if (key in VALIDATORS) return failed(VALIDATORS[key], value)
  if (key === 'eavesdrop') {
    return value === true || value === false || value === 'true' || value === 'false'
      ? null
      : invalid_rule('eavesdrop must be true or false')
  }
  return typeof value === 'string' ? null : invalid_rule(`${key} must be a string`)
}
const set_value = (rule, key, value) => {
  const error = check_key(key)
  if (error instanceof Error) return error
  const value_error = check_value(key, value)
  if (value_error instanceof Error) return value_error
  rule[key] = key === 'eavesdrop' ? value === true || value === 'true' : value
  return null
}
const read_value = (text, start) => {
  let index = start
  let out = ''
  let quoted = false
  let consumed = false
  while (index < text.length) {
    const char = text[index]
    if (char === '\\') {
      if (index + 1 >= text.length) return invalid_rule('dangling escape')
      out += text[index + 1]
      index += 2
      consumed = true
      continue
    }
    if (char === "'") {
      quoted = !quoted
      index += 1
      consumed = true
      continue
    }
    if (!quoted && (char === ',' || SPACE.test(char))) break
    out += char
    index += 1
    consumed = true
  }
  if (quoted) return invalid_rule('unterminated quote')
  if (!consumed) return invalid_rule('missing value')
  return { value: out, end: index }
}
const skip_space = (text, start) => {
  let index = start
  while (index < text.length && SPACE.test(text[index])) index += 1
  return index
}
export const parse_match = (text) => {
  if (typeof text !== 'string') return invalid_rule('rule must be a string')
  if (text.includes('\0')) return invalid_rule('rule contains NUL')
  const rule = {}
  let index = skip_space(text, 0)
  while (index < text.length) {
    const key_start = index
    while (index < text.length && KEY_CHARS.test(text[index])) index += 1
    const key = text.slice(key_start, index)
    if (key === '') return invalid_rule('missing key')
    if (Object.hasOwn(rule, key)) return invalid_rule(`duplicate key ${JSON.stringify(key)}`)
    index = skip_space(text, index)
    if (text[index] !== '=') return invalid_rule(`expected = after ${JSON.stringify(key)}`)
    index = skip_space(text, index + 1)
    const parsed = read_value(text, index)
    if (parsed instanceof Error) return parsed
    index = parsed.end
    const error = set_value(rule, key, parsed.value)
    if (error instanceof Error) return error
    index = skip_space(text, index)
    if (index >= text.length) break
    if (text[index] !== ',') return invalid_rule('expected comma between rule entries')
    index = skip_space(text, index + 1)
    if (index >= text.length) return invalid_rule('trailing comma')
  }
  return rule
}
const normalize_rule = (rule) => {
  if (rule === null || typeof rule !== 'object' || Array.isArray(rule)) return invalid_rule('rule must be an object')
  const normalized = {}
  for (const [key, value] of Object.entries(rule)) {
    if (value === undefined) continue
    const error = set_value(normalized, key, value)
    if (error instanceof Error) return error
  }
  return normalized
}
export const format_match = (rule) => {
  const normalized = normalize_rule(rule)
  if (normalized instanceof Error) return normalized
  return CANONICAL_KEYS.filter((key) => Object.hasOwn(normalized, key))
    .map((key) => `${key}=${quote_value(key === 'eavesdrop' ? String(normalized[key]) : normalized[key])}`)
    .join(',')
}
export const canonical_match = (text) => {
  const parsed = parse_match(text)
  return parsed instanceof Error ? parsed : format_match(parsed)
}
const in_path_namespace = (path, namespace) =>
  typeof path === 'string' &&
  (namespace === '/' ? path.startsWith('/') : path === namespace || path.startsWith(`${namespace}/`))
const in_name_namespace = (value, namespace) =>
  typeof value === 'string' && validate_bus_namespace(value) === null &&
  (value === namespace || value.startsWith(`${namespace}.`))
const has_name = (names, expected) => {
  if (names === null || names === undefined) return false
  if (typeof names.has === 'function') return names.has(expected)
  return Array.isArray(names) && names.includes(expected)
}
const sender_matches = (expected, fields, options) => {
  if (expected === undefined) return true
  if (fields.sender === expected) return true
  if (expected.startsWith(':')) return false
  if (has_name(options.sender_names, expected)) return true
  const owner = typeof options.owner_of === 'function' ? options.owner_of(expected) : options.sender_owner
  return owner !== undefined && owner !== null && owner === fields.sender
}
export const matches = (rule, message, options = {}) => {
  const resolved = typeof rule === 'string' ? parse_match(rule) : rule
  if (resolved === null || typeof resolved !== 'object' || resolved instanceof Error) return false
  if (message === null || typeof message !== 'object') return false
  const fields = message.fields ?? {}
  const body = Array.isArray(message.body) ? message.body : []
  if (resolved.type !== undefined && resolved.type !== message.type) return false
  if (!sender_matches(resolved.sender, fields, options)) return false
  for (const key of ['interface', 'member', 'path', 'destination']) {
    if (resolved[key] !== undefined && resolved[key] !== fields[key]) return false
  }
  if (resolved.path_namespace !== undefined && !in_path_namespace(fields.path, resolved.path_namespace)) return false
  if (resolved.arg0namespace !== undefined && !in_name_namespace(body[0], resolved.arg0namespace)) return false
  for (let index = 0; index < 64; index += 1) {
    const key = `arg${index}`
    if (resolved[key] !== undefined && (typeof body[index] !== 'string' || body[index] !== resolved[key])) return false
  }
  return true
}
