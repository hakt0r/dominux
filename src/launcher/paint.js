// paint — the launcher's own renderer: a view model straight into a BGRA frame.
// No layout engine, no HTML: the geometry is fixed and the numbers are known.

import { draw_text as bitmap_text, text_width as bitmap_width } from '../bar/paint.js'
import { mix, palette_of } from '../bar/theme.js'

export const HEADER_HEIGHT = 46
export const FIELD_HEIGHT = 34
export const ROW_HEIGHT = 30
export const FOOTER_HEIGHT = 30
export const PAD = 12

const MONO = 20
const MONO_GAP = 10
const TEXT_X = PAD + MONO + MONO_GAP + 6
const CARET = 7
const TITLE_SCALE = 1
const HINTS = [
  'enter run · tab actions · esc close',
  'enter run · tab argument · shift+tab back',
  'enter run · shift+tab back · esc close',
]
const ROLES = Object.freeze({ object: 'find', action: 'do', indirect: 'with' })

const write_pixel = (frame, width, height, x, y, color) => {
  if (x < 0 || y < 0 || x >= width || y >= height) return
  const at = (y * width + x) * 4
  frame[at] = color[2]
  frame[at + 1] = color[1]
  frame[at + 2] = color[0]
  frame[at + 3] = 0xff
}

const fill_rect = (frame, width, height, x, y, w, h, color) => {
  for (let row = y; row < y + h; row += 1) {
    for (let column = x; column < x + w; column += 1) write_pixel(frame, width, height, column, row, color)
  }
}

const stroke_rect = (frame, width, height, x, y, w, h, color) => {
  fill_rect(frame, width, height, x, y, w, 1, color)
  fill_rect(frame, width, height, x, y + h - 1, w, 1, color)
  fill_rect(frame, width, height, x, y, 1, h, color)
  fill_rect(frame, width, height, x + w - 1, y, 1, h, color)
}

const upper = (text) => String(text ?? '').toUpperCase()

export const create_painter = ({ width, height, theme = {}, typeface = null, small = null }) => {
  const palette = palette_of(theme)
  const frame = new Uint8Array(width * height * 4)

  const wide = typeface === null ? (text) => bitmap_width(String(text ?? ''), TITLE_SCALE) : (text) => typeface.width(text)
  const narrow = small === null ? wide : (text) => small.width(text)

  const text = (value, x, y, color, limit = width - PAD - x, face = null) => {
    if (face !== null) {
      face.draw(frame, width, height, value, x, y, color, limit)
      return
    }
    if (typeface !== null) {
      typeface.draw(frame, width, height, value, x, y, color, limit)
      return
    }
    bitmap_text(frame, width, height, value, x, y, TITLE_SCALE, color)
  }

  const right_text = (value, right, y, color, face = null) => {
    const used = face === null ? wide(value) : face.width(value)
    text(value, Math.max(PAD, right - used), y, color, width - PAD, face)
  }

  const header = (view) => {
    fill_rect(frame, width, height, 0, 0, width, HEADER_HEIGHT - 1, palette.panel)
    text(upper(view.title), PAD, 17, palette.accent, width / 2, small)
    right_text(upper(view.subtitle), width - PAD, 17, palette.dim, small)
    fill_rect(frame, width, height, 0, HEADER_HEIGHT - 1, width, 1, palette.border)
  }

  const row = (entry, index, cursor, y) => {
    const selected = index === cursor
    if (selected) fill_rect(frame, width, height, PAD / 2, y, width - PAD, ROW_HEIGHT - 2, mix(palette.panel, palette.text, 0.08))
    const box = mix(palette.panel, palette.text, 0.06)
    fill_rect(frame, width, height, PAD + 2, y + 5, MONO, MONO, box)
    text(entry.label.slice(0, 1).toUpperCase(), PAD + 7, y + 9, palette.accent, PAD + 2 + MONO, null)
    const limit = width - 170
    text(entry.label, TEXT_X, y + 4, palette.text, limit)
    if (entry.detail !== '') text(entry.detail, TEXT_X, y + 17, palette.dim, limit, small)
    if (entry.kind !== '') right_text(upper(entry.kind), width - PAD, y + 9, palette.dim, small)
    if (selected) stroke_rect(frame, width, height, PAD / 2, y, width - PAD, ROW_HEIGHT - 2, palette.accent)
  }

  const pane = (entry, y) => {
    const label = ROLES[entry.role] ?? entry.role
    text(upper(label), PAD, y + 11, palette.dim, 60, small)
    const value = entry.active ? entry.query : entry.chosen
    const x = PAD + 34
    const used = text(value, x, y + 8, entry.active ? palette.text : palette.dim, width - x - PAD)
    if (entry.active) fill_rect(frame, width, height, Math.min(width - PAD - CARET, x + used + 2), y + 9, CARET, 14, palette.accent)
    let cursor_y = y + FIELD_HEIGHT
    if (!entry.active) return cursor_y
    for (const [index, item] of entry.rows.entries()) {
      if (cursor_y + ROW_HEIGHT > height - FOOTER_HEIGHT) break
      row(item, index, entry.cursor, cursor_y)
      cursor_y += ROW_HEIGHT
    }
    return cursor_y
  }

  const footer = (view, y) => {
    const hint = HINTS[Math.max(0, Math.min(Number(view.stage) || 0, 2))]
    fill_rect(frame, width, height, 0, y, width, 1, palette.border)
    text(hint, PAD, y + 9, palette.dim, width - PAD * 2, small)
  }

  const paint = (view) => {
    fill_rect(frame, width, height, 0, 0, width, height, palette.panel)
    stroke_rect(frame, width, height, 0, 0, width, height, palette.border)
    header(view)
    let y = HEADER_HEIGHT
    for (const entry of view.panes) {
      if (entry.open !== true) continue
      y = pane(entry, y)
      fill_rect(frame, width, height, 0, y, width, 1, palette.border)
    }
    footer(view, height - FOOTER_HEIGHT)
    return frame
  }

  return { frame, paint, palette }
}
