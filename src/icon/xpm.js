import { MAX_PIXELS, MAX_SOURCE_SIDE } from './scale.js'; const BPP = 4; const decoder = new TextDecoder()
const NAMED = { black: [0, 0, 0, 255], white: [255, 255, 255, 255], red: [255, 0, 0, 255], green: [0, 255, 0, 255],
  blue: [0, 0, 255, 255], yellow: [255, 255, 0, 255], cyan: [0, 255, 255, 255], magenta: [255, 0, 255, 255],
  gray: [128, 128, 128, 255], grey: [128, 128, 128, 255], transparent: [0, 0, 0, 0], none: [0, 0, 0, 0],}
const text_of = (d) => typeof d === 'string' ? d : d instanceof Uint8Array ? decoder.decode(d)
  : d instanceof ArrayBuffer ? decoder.decode(new Uint8Array(d)) : String(d ?? '')
const unescape = (v) => v.replace(/\\(["\\nrt])/g, (_, c) => c === 'n' ? '\n' : c === 'r' ? '\r' : c === 't' ? '\t' : c)
const quoted_lines = (text) => { const lines = []; for (const line of text.split(/\r?\n/)) {
    const match = /"((?:[^"\\]|\\.)*)"/.exec(line); if (match !== null) lines.push(unescape(match[1]))}; return lines}
const header_of = (line) => { const parts = String(line ?? '').trim().split(/\s+/).map(Number)
  if (parts.length < 4 || parts.slice(0, 4).some((p) => !Number.isInteger(p))) return null
  const [width, height, colors, chars] = parts
  return width <= 0 || height <= 0 || colors <= 0 || chars <= 0 ? null : { width, height, colors, chars }}
const raw_lines = (text) => {
  const lines = text.replace(/\/\*[\s\S]*?\*\//g, '').split(/\r?\n/).map((l) => l.trim().replace(/[;,]+$/, ''))
  const at = lines.findIndex((line) => header_of(line) !== null)
  return at < 0 ? quoted_lines(text) : lines.slice(at).filter((line) => line !== '' && line !== '}')}
const lines_of = (text) => { const quoted = quoted_lines(text)
  return quoted.length > 0 && header_of(quoted[0]) !== null ? quoted : raw_lines(text)}
const hex_channel = (digits) => { const value = parseInt(digits, 16)
  return Number.isFinite(value) ? Math.round((value * 255) / (16 ** digits.length - 1)) : 0}
const color_of = (raw) => { const lower = String(raw ?? '').trim().toLowerCase()
  if (NAMED[lower] !== undefined) return NAMED[lower]; if (!lower.startsWith('#')) return null
  const digits = lower.slice(1); if (!/^[0-9a-f]+$/.test(digits)) return null
  const size = digits.length === 3 ? 1 : digits.length === 6 ? 2 : digits.length === 9 ? 3 : digits.length === 12 ? 4 : 0
  if (size === 0) return null
  return [0, 1, 2].map((i) => hex_channel(digits.slice(i * size, (i + 1) * size))).concat(255)}
const COLOR_TOKEN = /([a-zA-Z])\s+("[^"]*"|[^\s]+)/g; const color_line_of = (line, chars) => {
  if (line.length < chars) return null; const key = line.slice(0, chars); COLOR_TOKEN.lastIndex = 0; let match
  while ((match = COLOR_TOKEN.exec(line.slice(chars))) !== null) { if (match[1].toLowerCase() !== 'c') continue
    return { key, rgba: color_of(match[2].replace(/^"|"$/g, '')) }}; return null}
const within_limits = (width, height, max_side, max_pixels) =>
  width <= max_side && height <= max_side && width * height <= max_pixels; const color_table = (lines, header) => {
  const table = new Map(); for (let i = 0; i < header.colors; i += 1) { const line = lines[1 + i]
    if (line === undefined) return null; const parsed = color_line_of(line, header.chars)
    if (parsed === null) return null; table.set(parsed.key, parsed.rgba ?? [0, 0, 0, 0])}; return table}
const write_pixels = (rows, table, header) => { const rgba = new Uint8Array(header.width * header.height * BPP)
  for (let y = 0; y < header.height; y += 1) { const row = rows[y]
    if (row === undefined || row.length < header.width * header.chars) return null
    for (let x = 0; x < header.width; x += 1) {
      const color = table.get(row.slice(x * header.chars, (x + 1) * header.chars))
      if (color === undefined) return null; rgba.set(color, (y * header.width + x) * BPP)}}; return rgba}
export const parse_xpm = (data, { max_side = MAX_SOURCE_SIDE, max_pixels = MAX_PIXELS } = {}) => {
  const lines = lines_of(text_of(data)); const header = lines.length === 0 ? null : header_of(lines[0])
  if (header === null || !within_limits(header.width, header.height, max_side, max_pixels)) return null
  if (lines.length < 1 + header.colors + header.height) return null; const table = color_table(lines, header)
  if (table === null) return null; const rgba = write_pixels(lines.slice(1 + header.colors), table, header)
  return rgba === null ? null : { width: header.width, height: header.height, rgba }}
