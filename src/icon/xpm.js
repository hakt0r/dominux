import { MAX_PIXELS, MAX_SOURCE_SIDE } from './scale.js'

const BYTES_PER_PIXEL = 4
const decoder = new TextDecoder()
const NAMED = Object.freeze({
  black: [0, 0, 0, 255],
  white: [255, 255, 255, 255],
  red: [255, 0, 0, 255],
  green: [0, 255, 0, 255],
  blue: [0, 0, 255, 255],
  yellow: [255, 255, 0, 255],
  cyan: [0, 255, 255, 255],
  magenta: [255, 0, 255, 255],
  gray: [128, 128, 128, 255],
  grey: [128, 128, 128, 255],
  transparent: [0, 0, 0, 0],
  none: [0, 0, 0, 0],
})

const text_of = (data) => {
  if (typeof data === 'string') return data
  if (data instanceof Uint8Array) return decoder.decode(data)
  if (data instanceof ArrayBuffer) return decoder.decode(new Uint8Array(data))
  return String(data ?? '')
}

const unescape = (value) =>
  value.replace(/\\(["\\nrt])/g, (_, character) => {
    if (character === 'n') return '\n'
    if (character === 'r') return '\r'
    if (character === 't') return '\t'
    return character
  })

const quoted_lines = (text) => {
  const lines = []
  for (const line of text.split(/\r?\n/)) {
    const match = /"((?:[^"\\]|\\.)*)"/.exec(line)
    if (match !== null) lines.push(unescape(match[1]))
  }
  return lines
}

const header_of = (line) => {
  const parts = String(line ?? '').trim().split(/\s+/).map(Number)
  if (parts.length < 4 || parts.slice(0, 4).some((part) => !Number.isInteger(part))) return null
  const [width, height, colors, chars] = parts
  if (width <= 0 || height <= 0 || colors <= 0 || chars <= 0) return null
  return { width, height, colors, chars }
}

const raw_lines = (text) => {
  const body = text.replace(/\/\*[\s\S]*?\*\//g, '')
  const lines = body.split(/\r?\n/).map((line) => line.trim().replace(/[;,]+$/, ''))
  const at = lines.findIndex((line) => header_of(line) !== null)
  return at < 0 ? quoted_lines(text) : lines.slice(at).filter((line) => line !== '' && line !== '}')
}

const lines_of = (text) => {
  const quoted = quoted_lines(text)
  if (quoted.length > 0 && header_of(quoted[0]) !== null) return quoted
  return raw_lines(text)
}

const hex_channel = (digits) => {
  const value = parseInt(digits, 16)
  if (!Number.isFinite(value)) return 0
  const max = 16 ** digits.length - 1
  return Math.round((value * 255) / max)
}

const color_of = (raw) => {
  const value = String(raw ?? '').trim()
  const lower = value.toLowerCase()
  if (NAMED[lower] !== undefined) return NAMED[lower]
  if (!lower.startsWith('#')) return null
  const digits = lower.slice(1)
  if (!/^[0-9a-f]+$/.test(digits)) return null
  if (digits.length === 3) {
    return [hex_channel(digits[0]), hex_channel(digits[1]), hex_channel(digits[2]), 255]
  }
  if (digits.length === 6) {
    return [hex_channel(digits.slice(0, 2)), hex_channel(digits.slice(2, 4)), hex_channel(digits.slice(4, 6)), 255]
  }
  if (digits.length === 9) {
    return [hex_channel(digits.slice(0, 3)), hex_channel(digits.slice(3, 6)), hex_channel(digits.slice(6, 9)), 255]
  }
  if (digits.length === 12) {
    return [hex_channel(digits.slice(0, 4)), hex_channel(digits.slice(4, 8)), hex_channel(digits.slice(8, 12)), 255]
  }
  return null
}

const COLOR_TOKEN = /([a-zA-Z])\s+("[^"]*"|[^\s]+)/g

const color_line_of = (line, chars) => {
  if (line.length < chars) return null
  const key = line.slice(0, chars)
  const rest = line.slice(chars)
  COLOR_TOKEN.lastIndex = 0
  let match
  while ((match = COLOR_TOKEN.exec(rest)) !== null) {
    if (match[1].toLowerCase() !== 'c') continue
    const raw = match[2].replace(/^"|"$/g, '')
    return { key, rgba: color_of(raw) }
  }
  return null
}

const within_limits = (width, height, max_side, max_pixels) =>
  width <= max_side && height <= max_side && width * height <= max_pixels

const color_table = (lines, header) => {
  const table = new Map()
  for (let index = 0; index < header.colors; index += 1) {
    const line = lines[1 + index]
    if (line === undefined) return null
    const parsed = color_line_of(line, header.chars)
    if (parsed === null) return null
    table.set(parsed.key, parsed.rgba ?? [0, 0, 0, 0])
  }
  return table
}

const write_pixels = (rows, table, header) => {
  const rgba = new Uint8Array(header.width * header.height * BYTES_PER_PIXEL)
  for (let y = 0; y < header.height; y += 1) {
    const row = rows[y]
    if (row === undefined || row.length < header.width * header.chars) return null
    for (let x = 0; x < header.width; x += 1) {
      const key = row.slice(x * header.chars, (x + 1) * header.chars)
      const color = table.get(key)
      if (color === undefined) return null
      rgba.set(color, (y * header.width + x) * BYTES_PER_PIXEL)
    }
  }
  return rgba
}

export const parse_xpm = (data, { max_side = MAX_SOURCE_SIDE, max_pixels = MAX_PIXELS } = {}) => {
  const text = text_of(data)
  const lines = lines_of(text)
  const header = lines.length === 0 ? null : header_of(lines[0])
  if (header === null) return null
  if (!within_limits(header.width, header.height, max_side, max_pixels)) return null
  if (lines.length < 1 + header.colors + header.height) return null
  const table = color_table(lines, header)
  if (table === null) return null
  const rgba = write_pixels(lines.slice(1 + header.colors), table, header)
  if (rgba === null) return null
  return { width: header.width, height: header.height, rgba }
}

export const is_xpm = (data) => parse_xpm(data) !== null
export const decode_xpm = parse_xpm
