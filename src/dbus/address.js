const ENCODER = new TextEncoder()
const DECODER = new TextDecoder()
const HEX = /^[0-9a-fA-F]{2}$/

export const parse_address = (text) => {
  if (typeof text !== 'string' || text.trim() === '') return new Error('dbus: empty bus address')
  for (const entry of text.split(';')) {
    const endpoint = parse_entry(entry.trim())
    if (endpoint !== null) return endpoint
  }
  return new Error(`dbus: no unix:path address in ${JSON.stringify(text)}`)
}

const parse_entry = (entry) => {
  if (entry === '') return null
  const colon = entry.indexOf(':')
  if (colon < 0) return null
  if (entry.slice(0, colon) !== 'unix') return null
  const path = find_path(entry.slice(colon + 1))
  return path === null ? null : { transport: 'unix', path }
}

const find_path = (params) => {
  for (const pair of params.split(',')) {
    const equals = pair.indexOf('=')
    if (equals < 0) continue
    if (pair.slice(0, equals).trim() !== 'path') continue
    const path = percent_decode(pair.slice(equals + 1).trim())
    if (path !== '') return path
  }
  return null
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
