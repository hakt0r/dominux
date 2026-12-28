const DECODER = new TextDecoder()
const RESULT_CODES = Object.freeze([
  'OK', 'ERROR', 'RING', 'NO CARRIER', 'BUSY', 'NO ANSWER', 'NO DIALTONE', 'CONNECTED',
])

const split_quoted = (text, separator) => {
  const parts = []
  let current = ''
  let quoted = false
  let depth = 0
  for (const char of text) {
    if (char === '"') quoted = !quoted
    if (!quoted && char === '(') depth += 1
    if (!quoted && char === ')') depth -= 1
    if (!quoted && depth === 0 && char === separator) {
      parts.push(current.trim())
      current = ''
      continue
    }
    current += char
  }
  parts.push(current.trim())
  return parts
}

const coerce = (value) => {
  const text = value.trim()
  if (text.startsWith('"') && text.endsWith('"')) return text.slice(1, -1)
  return /^-?\d+$/.test(text) ? Number(text) : text
}

export const parse_args = (text) => {
  if (text === undefined || text === null || text === '') return []
  return split_quoted(String(text), ',').map(coerce)
}

export const parse_indicators = (text) => {
  const pattern = /"([^"]+)"\s*,\s*\(\s*(-?\d+)\s*[-,]\s*(-?\d+)\s*\)/g
  const out = []
  let match = pattern.exec(String(text ?? ''))
  while (match !== null) {
    out.push({ name: match[1], min: Number(match[2]), max: Number(match[3]) })
    match = pattern.exec(String(text ?? ''))
  }
  return out
}

const parse_command = (raw) => {
  const body = raw.slice(2)
  if (body === '') return { kind: 'command', name: '', args: [], query: false, raw }
  if (body.endsWith('=?')) {
    return { kind: 'command', name: body.slice(0, -2), args: [], query: true, test: true, raw }
  }
  if (body.endsWith('?')) {
    return { kind: 'command', name: body.slice(0, -1), args: [], query: true, raw }
  }
  const equal = body.indexOf('=')
  if (equal >= 0) {
    return {
      kind: 'command',
      name: body.slice(0, equal),
      args: parse_args(body.slice(equal + 1)),
      query: false,
      raw,
    }
  }
  if (body.startsWith('D') || body.startsWith('d')) {
    return { kind: 'command', name: 'D', args: parse_args(body.slice(1)), query: false, raw }
  }
  if (body.length === 1) return { kind: 'command', name: body, args: [], query: false, raw }
  if (body.startsWith('+')) return { kind: 'command', name: body, args: [], query: false, raw }
  return { kind: 'command', name: body[0], args: [body.slice(1)], query: false, raw }
}

const parse_response = (raw) => {
  const colon = raw.indexOf(':')
  const name = (colon < 0 ? raw : raw.slice(0, colon)).trim()
  const body = colon < 0 ? '' : raw.slice(colon + 1).trim()
  if (name === '+CIND' && body.includes('(')) {
    return { kind: 'response', name, args: [], body, definitions: parse_indicators(body), raw }
  }
  return { kind: 'response', name, args: parse_args(body), body, raw }
}

export const parse_line = (line) => {
  const raw = String(line ?? '').replace(/\r/g, '').trim()
  if (raw === '') return null
  if (raw.startsWith('AT')) return parse_command(raw)
  if (raw.startsWith('+')) return parse_response(raw)
  if (raw === '>') return { kind: 'prompt', raw }
  const upper = raw.toUpperCase()
  if (RESULT_CODES.includes(upper)) return { kind: 'result', status: upper, raw }
  return { kind: 'other', text: raw, raw }
}

export const encode_command = (name, args = []) => {
  const value = String(name ?? '')
  if (value === 'D' || value === 'd') return `ATD${args.map(String).join('')}\r`
  if (args.length === 0) return `AT${value}\r`
  return `AT${value}=${args.map(String).join(',')}\r`
}

export const encode_response = (name, args = []) => {
  const head = String(name ?? '')
  if (args.length === 0) return `${head}\r\n`
  return `${head}: ${args.map(String).join(',')}\r\n`
}

export const encode_result = (status = 'OK') => `${String(status).toUpperCase()}\r\n`

export const create_at_parser = ({ on_message = null } = {}) => {
  let buffer = ''
  const push = (chunk) => {
    buffer += typeof chunk === 'string' ? chunk : DECODER.decode(chunk)
    const lines = buffer.split(/\r\n|\r|\n/)
    buffer = lines.pop() ?? ''
    const messages = []
    for (const line of lines) {
      const message = parse_line(line)
      if (message === null) continue
      messages.push(message)
      if (typeof on_message === 'function') on_message(message)
    }
    return messages
  }
  return {
    push,
    reset: () => {
      buffer = ''
    },
    get pending() {
      return buffer
    },
  }
}
