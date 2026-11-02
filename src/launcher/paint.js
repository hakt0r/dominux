// paint — the launcher's own renderer: a view model straight into a BGRA frame.
// No layout engine, no HTML: the geometry is fixed and the numbers are known.

import { clamp_milli } from '../display.js'
import { draw_text as bitmap_text, text_width as bitmap_width } from '../bar/bitmap.js'
import { mix, palette_of } from '../bar/theme.js'

const BASE = Object.freeze({
  width: 760,
  header: 46,
  field: 34,
  row: 30,
  footer: 30,
  pad: 12,
  mono: 20,
  mono_gap: 10,
  caret: 7,
  min_height: 180,
  max_height: 560,
})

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

export const metrics_of = (milli = 1000) => {
  const ratio = clamp_milli(milli) / 1000
  const at = (value) => Math.round(value * ratio)
  return Object.freeze({
    ratio,
    bitmap_scale: Math.max(1, Math.round(ratio)),
    width: at(BASE.width),
    header: at(BASE.header),
    field: at(BASE.field),
    row: at(BASE.row),
    footer: at(BASE.footer),
    pad: at(BASE.pad),
    mono: at(BASE.mono),
    mono_gap: at(BASE.mono_gap),
    caret: at(BASE.caret),
    min_height: at(BASE.min_height),
    max_height: at(BASE.max_height),
    text_x: at(BASE.pad + BASE.mono + BASE.mono_gap + 6),
  })
}

export const create_painter = ({ width, height, theme = {}, typeface = null, small = null, milli = 1000 }) => {
  const palette = palette_of(theme)
  const frame = new Uint8Array(width * height * 4)
  const metrics = metrics_of(milli)
  const scale = metrics.bitmap_scale
  const at = (value) => Math.round(value * metrics.ratio)

  const wide = typeface === null
    ? (value) => bitmap_width(String(value ?? ''), scale)
    : (value) => typeface.width(value)

  const text = (value, x, y, color, limit = width - metrics.pad - x, face = null) => {
    if (face !== null) return face.draw(frame, width, height, value, x, y, color, limit)
    if (typeface !== null) return typeface.draw(frame, width, height, value, x, y, color, limit)
    return bitmap_text(frame, width, height, value, x, y, scale, color)
  }

  const right_text = (value, right, y, color, face = null) => {
    const used = face === null ? wide(value) : face.width(value)
    text(value, Math.max(metrics.pad, right - used), y, color, width - metrics.pad, face)
  }

  const header = (view) => {
    fill_rect(frame, width, height, 0, 0, width, metrics.header - 1, palette.panel)
    text(upper(view.title), metrics.pad, at(17), palette.accent, width / 2, small)
    right_text(upper(view.subtitle), width - metrics.pad, at(17), palette.dim, small)
    fill_rect(frame, width, height, 0, metrics.header - 1, width, 1, palette.border)
  }

  const row = (entry, index, cursor, y) => {
    const selected = index === cursor
    const highlight = mix(palette.panel, palette.text, 0.08)
    if (selected) fill_rect(frame, width, height, metrics.pad / 2, y, width - metrics.pad, metrics.row - 2, highlight)
    const box = mix(palette.panel, palette.text, 0.06)
    const glyph_x = metrics.pad + at(7)
    const glyph_limit = metrics.pad + at(2) + metrics.mono
    fill_rect(frame, width, height, metrics.pad + at(2), y + at(5), metrics.mono, metrics.mono, box)
    text(entry.label.slice(0, 1).toUpperCase(), glyph_x, y + at(9), palette.accent, glyph_limit, null)
    const limit = width - at(170)
    text(entry.label, metrics.text_x, y + at(4), palette.text, limit)
    if (entry.detail !== '') text(entry.detail, metrics.text_x, y + at(17), palette.dim, limit, small)
    if (entry.kind !== '') right_text(upper(entry.kind), width - metrics.pad, y + at(9), palette.dim, small)
    if (selected) stroke_rect(frame, width, height, metrics.pad / 2, y, width - metrics.pad, metrics.row - 2, palette.accent)
  }

  const rows = (entry, y) => {
    let cursor_y = y + metrics.field
    if (!entry.active) return cursor_y
    for (const [index, item] of entry.rows.entries()) {
      if (cursor_y + metrics.row > height - metrics.footer) break
      row(item, index, entry.cursor, cursor_y)
      cursor_y += metrics.row
    }
    return cursor_y
  }

  const pane = (entry, y) => {
    const label = ROLES[entry.role] ?? entry.role
    text(upper(label), metrics.pad, y + at(11), palette.dim, at(60), small)
    const value = entry.active ? entry.query : entry.chosen
    const x = metrics.pad + at(34)
    const used = text(value, x, y + at(8), entry.active ? palette.text : palette.dim, width - x - metrics.pad)
    const caret_x = Math.min(width - metrics.pad - metrics.caret, x + used + at(2))
    if (entry.active) fill_rect(frame, width, height, caret_x, y + at(9), metrics.caret, at(14), palette.accent)
    return rows(entry, y)
  }

  const footer = (view, y) => {
    const hint = HINTS[Math.max(0, Math.min(Number(view.stage) || 0, 2))]
    fill_rect(frame, width, height, 0, y, width, 1, palette.border)
    text(hint, metrics.pad, y + at(9), palette.dim, width - metrics.pad * 2, small)
  }

  const panes = (view) => {
    let y = metrics.header
    for (const entry of view.panes) {
      if (entry.open !== true) continue
      y = pane(entry, y)
      fill_rect(frame, width, height, 0, y, width, 1, palette.border)
    }
  }

  const paint = (view) => {
    fill_rect(frame, width, height, 0, 0, width, height, palette.panel)
    stroke_rect(frame, width, height, 0, 0, width, height, palette.border)
    header(view)
    panes(view)
    footer(view, height - metrics.footer)
    return frame
  }

  return { frame, paint, palette }
}
