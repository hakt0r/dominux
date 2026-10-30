// ansi — a tiny truecolor screen buffer: SGR, width-aware text and boxes.

const ESC = '\x1b'
const CSI = `${ESC}[`

export const RESET = `${CSI}0m`
export const HIDE_CURSOR = `${CSI}?25l`
export const SHOW_CURSOR = `${CSI}?25h`
export const ALT_ON = `${CSI}?1049h`
export const ALT_OFF = `${CSI}?1049l`

const ERASE_LINE = `${CSI}2K`
const ERASE_BELOW = `${CSI}0J`
const HOME = `${CSI}H`
const CLEAR = `${CSI}2J`
const UP = (rows) => `${CSI}${rows}A\r`

const WIDE = [
  [0x1100, 0x115f], [0x2e80, 0xa4cf], [0xac00, 0xd7a3], [0xf900, 0xfaff],
  [0xfe30, 0xfe4f], [0xff00, 0xff60], [0xffe0, 0xffe6], [0x1f300, 0x1f64f],
  [0x1f900, 0x1f9ff], [0x20000, 0x3fffd],
]

const hex_bytes = (value) => {
  const number = Number.parseInt(String(value).replace('#', ''), 16)
  return [(number >> 16) & 0xff, (number >> 8) & 0xff, number & 0xff]
}

export const rgb = (value) => (Array.isArray(value) ? value : hex_bytes(value))

export const fore = (value) => {
  const [r, g, b] = rgb(value)
  return `${CSI}38;2;${r};${g};${b}m`
}

export const back = (value) => {
  const [r, g, b] = rgb(value)
  return `${CSI}48;2;${r};${g};${b}m`
}

export const mix = (from, to, amount) => {
  const start = rgb(from)
  const end = rgb(to)
  const t = Math.max(0, Math.min(1, amount))
  return start.map((value, index) => Math.round(value + (end[index] - value) * t))
}

export const paint = (text, spec = {}) => {
  const codes = []
  if (spec.color !== undefined) codes.push(fore(spec.color))
  if (spec.background !== undefined) codes.push(back(spec.background))
  if (spec.bold === true) codes.push(`${CSI}1m`)
  if (spec.dim === true) codes.push(`${CSI}2m`)
  return codes.length === 0 ? text : `${codes.join('')}${text}${RESET}`
}

const cell_width = (code) => {
  if (code === 0 || (code >= 0x0300 && code <= 0x036f)) return 0
  return WIDE.some(([low, high]) => code >= low && code <= high) ? 2 : 1
}

const escape_at = (text, index) => {
  const match = /^\x1b\[[0-9;?]*[A-Za-z]/.exec(text.slice(index))
  return match === null ? 1 : match[0].length
}

export const visibleWidth = (text) => {
  let width = 0
  let index = 0
  while (index < text.length) {
    if (text[index] === ESC) {
      index += escape_at(text, index)
      continue
    }
    const code = text.codePointAt(index)
    width += cell_width(code)
    index += code > 0xffff ? 2 : 1
  }
  return width
}

export const stripAnsi = (text) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')

export const truncate = (text, width) => {
  if (visibleWidth(text) <= width) return text
  let out = ''
  let used = 0
  let styled = false
  let index = 0
  while (index < text.length && used < width) {
    if (text[index] === ESC) {
      const size = escape_at(text, index)
      out += text.slice(index, index + size)
      styled = true
      index += size
      continue
    }
    const code = text.codePointAt(index)
    const size = code > 0xffff ? 2 : 1
    const cell = cell_width(code)
    if (used + cell > width) break
    out += text.slice(index, index + size)
    used += cell
    index += size
  }
  return styled ? `${out}${RESET}` : out
}

export const padRight = (text, width) => {
  const gap = width - visibleWidth(text)
  return gap > 0 ? `${text}${' '.repeat(gap)}` : text
}

export const fit = (text, width) => padRight(truncate(text, width), width)

export const wrap = (text, width) => {
  const words = String(text).split(/\s+/).filter(Boolean)
  const lines = []
  let line = ''
  for (const word of words) {
    const next = line === '' ? word : `${line} ${word}`
    if (visibleWidth(next) <= width) {
      line = next
      continue
    }
    if (line !== '') lines.push(line)
    line = word
  }
  if (line !== '') lines.push(line)
  return lines
}

export const panel = ({ width, title = '', lines, glyphs, border, titleColor = border }) => {
  const inner = Math.max(2, width - 4)
  const label = title === '' ? '' : ` ${title} `
  const head = title === ''
    ? paint(glyphs.tl + glyphs.h.repeat(Math.max(0, width - 2)) + glyphs.tr, { color: border })
    : paint(glyphs.tl + glyphs.h, { color: border }) +
      paint(label, { color: titleColor, bold: true }) +
      paint(glyphs.h.repeat(Math.max(0, width - 3 - visibleWidth(label))) + glyphs.tr, { color: border })
  const body = lines.map((line) => {
    const inner_line = fit(line === undefined ? '' : line, inner)
    return `${paint(glyphs.v, { color: border })} ${inner_line} ${paint(glyphs.v, { color: border })}`
  })
  const foot = paint(glyphs.bl + glyphs.h.repeat(Math.max(0, width - 2)) + glyphs.br, { color: border })
  return [head, ...body, foot]
}

export const createScreen = () => {
  let drawn = 0
  let active = false
  const enter = () => {
    if (active) return
    active = true
    drawn = 0
    console.log(`${ALT_ON}${HIDE_CURSOR}${HOME}${CLEAR}`)
  }
  const render = (lines) => {
    if (lines.length === 0) return
    const move = drawn > 0 ? UP(drawn) : HOME
    const body = lines.map((line) => `${ERASE_LINE}${line}\r`).join('\n')
    console.log(`${move}${body}${ERASE_BELOW}`)
    drawn = lines.length
  }
  const exit = () => {
    if (!active) return
    active = false
    drawn = 0
    console.log(`${RESET}${SHOW_CURSOR}${ALT_OFF}`)
  }
  const restore = () => exit()
  return { enter, render, exit, restore }
}
