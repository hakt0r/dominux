const ENCODER = new TextEncoder()
const DECODER = new TextDecoder()
const HEX = /^[0-9a-fA-F]{2}$/
const UNRESERVED = /[A-Za-z0-9_\-/.]/

const decode_parameter = (value) => {
  const decoded = percent_decode(value)
  return decoded.includes('\0') ? null : decoded
}

const parse_params = (params) => {
  const values = {}
  for (const pair of params.split(',')) {
    const equals = pair.indexOf('=')
    if (equals < 0) continue
    const key = pair.slice(0, equals).trim()
    if (key !== 'path' && key !== 'abstract' && key !== 'guid') continue
    const value = decode_parameter(pair.slice(equals + 1).trim())
    if (value !== null) values[key] = value
  }
  return values
}

const parse_entry = (entry) => {
  if (entry === '') return null
  const colon = entry.indexOf(':')
  if (colon < 0) return null
  if (entry.slice(0, colon) !== 'unix') return null
  const values = parse_params(entry.slice(colon + 1))
  const has_path = typeof values.path === 'string' && values.path !== ''
  const has_abstract = typeof values.abstract === 'string' && values.abstract !== ''
  if (has_path === has_abstract) return null
  const address = has_path
    ? { transport: 'unix', path: values.path }
    : { transport: 'unix', abstract: values.abstract }
  if (values.guid !== undefined && values.guid !== '') address.guid = values.guid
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
    } else {
      literal += text[index]
    }
  }
  flush()
  return DECODER.decode(Uint8Array.from(bytes))
}

export const percent_encode = (text) => {
  let out = ''
  for (const byte of ENCODER.encode(text)) {
    const char = String.fromCharCode(byte)
    out += UNRESERVED.test(char) ? char : `%${byte.toString(16).padStart(2, '0').toUpperCase()}`
  }
  return out
}

export const format_address = (endpoint) => {
  if (endpoint === null || typeof endpoint !== 'object') return new Error('dbus: invalid bus address')
  if (endpoint.transport !== 'unix') return new Error('dbus: only unix sockets are supported')
  const has_path = typeof endpoint.path === 'string' && endpoint.path !== ''
  const has_abstract = typeof endpoint.abstract === 'string' && endpoint.abstract !== ''
  if (has_path === has_abstract) return new Error('dbus: unix address needs exactly one of path or abstract')
  const value = has_path ? endpoint.path : endpoint.abstract
  if (value.includes('\0')) return new Error('dbus: unix address contains a NUL byte')
  const key = has_path ? 'path' : 'abstract'
  let text = `unix:${key}=${percent_encode(value)}`
  if (endpoint.guid !== undefined && endpoint.guid !== null) {
    if (typeof endpoint.guid !== 'string' || endpoint.guid === '' || endpoint.guid.includes('\0')) {
      return new Error('dbus: invalid guid parameter')
    }
    text += `,guid=${percent_encode(endpoint.guid)}`
  }
  return text
}
