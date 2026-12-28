const ENCODER = new TextEncoder()
const DECODER = new TextDecoder()
const HEX = /^[0-9a-fA-F]{2}$/
const UNRESERVED = /[A-Za-z0-9_\-/.]/
const KEYS = new Set(['path', 'abstract', 'guid'])
const parse_params = (params) => {
  const values = {}
  for (const pair of params.split(',')) {
    const equals = pair.indexOf('=')
    if (equals < 0) continue
    const key = pair.slice(0, equals).trim()
    if (!KEYS.has(key)) continue
    const decoded = percent_decode(pair.slice(equals + 1).trim())
    if (!decoded.includes('\0')) values[key] = decoded
  }
  return values
}
const parse_entry = (entry) => {
  const colon = entry.indexOf(':')
  if (colon < 0 || entry.slice(0, colon) !== 'unix') return null
  const { path, abstract, guid } = parse_params(entry.slice(colon + 1))
  const has_path = typeof path === 'string' && path !== ''
  const has_abstract = typeof abstract === 'string' && abstract !== ''
  if (has_path === has_abstract) return null
  const address = { transport: 'unix', ...(has_path ? { path } : { abstract }) }
  if (guid !== undefined && guid !== '') address.guid = guid
  return address
}
export const parse_address = (text) => {
  if (typeof text !== 'string' || text.trim() === '') return new Error('dbus: empty bus address')
  for (const entry of text.split(';')) {
    const endpoint = parse_entry(entry.trim())
    if (endpoint !== null) return endpoint
  }
  return new Error(`dbus: no supported unix address in ${JSON.stringify(text)}`)
}
export const percent_decode = (text) => {
  const bytes = []
  let literal = ''
  const flush = () => {
    for (const byte of ENCODER.encode(literal)) bytes.push(byte)
    literal = ''
  }
  for (let index = 0; index < text.length; index += 1) {
    const triple = text.slice(index + 1, index + 3)
    if (text[index] === '%' && HEX.test(triple)) {
      flush()
      bytes.push(parseInt(triple, 16))
      index += 2
    } else literal += text[index]
  }
  flush()
  return DECODER.decode(Uint8Array.from(bytes))
}
export const percent_encode = (text) =>
  [...ENCODER.encode(text)].map((byte) => {
    const char = String.fromCharCode(byte)
    return UNRESERVED.test(char) ? char : `%${byte.toString(16).padStart(2, '0').toUpperCase()}`
  }).join('')
export const format_address = (endpoint) => {
  if (endpoint === null || typeof endpoint !== 'object') return new Error('dbus: invalid bus address')
  if (endpoint.transport !== 'unix') return new Error('dbus: only unix sockets are supported')
  const has_path = typeof endpoint.path === 'string' && endpoint.path !== ''
  const has_abstract = typeof endpoint.abstract === 'string' && endpoint.abstract !== ''
  if (has_path === has_abstract) return new Error('dbus: unix address needs exactly one of path or abstract')
  const value = has_path ? endpoint.path : endpoint.abstract
  if (value.includes('\0')) return new Error('dbus: unix address contains a NUL byte')
  let text = `unix:${has_path ? 'path' : 'abstract'}=${percent_encode(value)}`
  if (endpoint.guid === undefined || endpoint.guid === null) return text
  if (typeof endpoint.guid !== 'string' || endpoint.guid === '' || endpoint.guid.includes('\0')) {
    return new Error('dbus: invalid guid parameter')
  }
  return `${text},guid=${percent_encode(endpoint.guid)}`
}
