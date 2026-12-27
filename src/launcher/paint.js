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
  'enter run/browse · tab verbs · esc close',
  'enter run · tab argument · shift+tab back',
  'enter run · shift+tab back · esc close',
]
const FORM_HINT = 'enter submit · tab field · esc cancel'
const COLUMNS = 3
const ROLES = Object.freeze({ object: 'find', action: 'do', indirect: 'with' })
const STAGES = Object.freeze(['object', 'action', 'indirect'])
const PLACEHOLDERS = Object.freeze({ object: 'object', action: 'verb', indirect: 'argument' })
const LABEL_COLUMN = 150
const ARROW = '→'

const blank_pane = (role) => ({
  role,
  open: true,
  active: false,
  pending: true,
  query: '',
  chosen: '',
  cursor: 0,
  rows: [],
  form: null,
})

// The sentence is always Find → Do → With; a model that omits future stages
// still paints the pending panes instead of a flat list.
const panes_of = (view) => STAGES.map((role, at) => view.panes?.[at] ?? blank_pane(role))

const fill_rect = (frame, width, height, x, y, w, h, color) => {
  const left = Math.max(0, x)
  const right = Math.min(width, x + w)
  const top = Math.max(0, y)
  const bottom = Math.min(height, y + h)
  if (right <= left || bottom <= top) return
  const pixels = new Uint32Array(frame.buffer, frame.byteOffset, width * height)
  const word = (color[2] | (color[1] << 8) | (color[0] << 16) | 0xff000000) >>> 0
  for (let row = top; row < bottom; row += 1) pixels.fill(word, row * width + left, row * width + right)
}

const stroke_rect = (frame, width, height, x, y, w, h, color) => {
  fill_rect(frame, width, height, x, y, w, 1, color)
  fill_rect(frame, width, height, x, y + h - 1, w, 1, color)
  fill_rect(frame, width, height, x, y, 1, h, color)
  fill_rect(frame, width, height, x + w - 1, y, 1, h, color)
}

const upper = (text) => String(text ?? '').toUpperCase()
const first = (text) => Array.from(String(text ?? ''))[0] ?? ''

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
    return bitmap_text(frame, width, height, value, x, y, scale, color, limit)
  }

  const right_text = (value, right, y, color, face = null) => {
    const used = face === null ? wide(value) : face.width(value)
    text(value, Math.max(metrics.pad, right - used), y, color, width - metrics.pad, face)
  }

  const chip = (value, x, y, color) => {
    const label = upper(value)
    const inner = wide(label)
    const box = inner + at(8)
    fill_rect(frame, width, height, x, y + at(4), box, at(16), mix(palette.panel, color, 0.18))
    text(label, x + at(4), y + at(7), color, x + box, small)
    return box
  }

  const header = (view) => {
    fill_rect(frame, width, height, 0, 0, width, metrics.header - 1, palette.panel)
    text(upper(view.title), metrics.pad, at(17), palette.accent, width / 2, small)
    right_text(upper(view.subtitle), width - metrics.pad, at(17), palette.dim, small)
    fill_rect(frame, width, height, 0, metrics.header - 1, width, 1, palette.border)
  }

  const glyph_of = (entry) => {
    const icon = String(entry.icon ?? '').trim()
    return icon === '' ? upper(first(entry.label)) : first(icon)
  }

  const row = (entry, index, cursor, y) => {
    const selected = index === cursor
    const highlight = mix(palette.panel, palette.text, 0.08)
    if (selected) fill_rect(frame, width, height, metrics.pad / 2, y, width - metrics.pad, metrics.row - 2, highlight)
    const box = mix(palette.panel, palette.text, 0.06)
    fill_rect(frame, width, height, metrics.pad + at(2), y + at(5), metrics.mono, metrics.mono, box)
    text(glyph_of(entry), metrics.pad + at(7), y + at(9), palette.accent, metrics.text_x - at(2), null)
    const hint = String(entry.hint ?? '')
    const hint_w = hint === '' ? 0 : wide(upper(hint)) + at(10)
    const kind_w = entry.kind === '' ? 0 : wide(upper(entry.kind)) + at(16)
    const limit = width - metrics.pad - hint_w - kind_w
    text(entry.label, metrics.text_x, y + at(4), palette.text, limit)
    if (entry.detail !== '') text(entry.detail, metrics.text_x, y + at(17), palette.dim, limit, small)
    if (entry.kind !== '') right_text(upper(entry.kind), width - metrics.pad - hint_w, y + at(9), palette.dim, small)
    if (hint !== '') right_text(upper(hint), width - metrics.pad, y + at(9), palette.accent, small)
    if (selected) {
      fill_rect(frame, width, height, metrics.pad / 2, y, at(2), metrics.row - 2, palette.accent)
      stroke_rect(frame, width, height, metrics.pad / 2, y, width - metrics.pad, metrics.row - 2, palette.accent)
    }
  }

  const caret_at = (x, y) => fill_rect(frame, width, height, x + at(2), y, metrics.caret, at(14), palette.accent)

  const form_rows = (form, top) => {
    let y = top
    for (const [index, field] of form.fields.entries()) {
      const selected = index === form.index
      if (selected) {
        const highlight = mix(palette.panel, palette.text, 0.05)
        fill_rect(frame, width, height, metrics.pad / 2, y, width - metrics.pad, metrics.row - 2, highlight)
      }
      const limit = metrics.pad + at(LABEL_COLUMN)
      text(upper(field.label), metrics.pad + at(6), y + at(9), selected ? palette.text : palette.dim, limit, small)
      const value = field.secret ? '*'.repeat(String(field.value).length) : String(field.value)
      const x = limit + at(8)
      text(value, x, y + at(9), palette.text, width - metrics.pad)
      if (selected) caret_at(x + wide(value), y + at(9))
      y += metrics.row
    }
    return y
  }

  const rows_of = (entry, y) => {
    if (entry.active !== true) return y
    if (entry.form !== null && entry.form !== undefined) return form_rows(entry.form, y)
    let cursor_y = y
    for (const [index, item] of (entry.rows ?? []).entries()) {
      if (cursor_y + metrics.row > height - metrics.footer) break
      row(item, index, entry.cursor, cursor_y)
      cursor_y += metrics.row
    }
    return cursor_y
  }

  const col_at = (index) => Math.min(width, Math.round((width * index) / COLUMNS))

  const pane_field = (entry, index) => {
    const left = col_at(index)
    const right = col_at(index + 1)
    const active = entry.active === true
    const pending = entry.pending === true
    const role = ROLES[entry.role] ?? entry.role
    const width_of = chip(role, left + metrics.pad, metrics.header + at(9), active ? palette.accent : palette.dim)
    const x = left + metrics.pad + width_of + at(10)
    const chosen = active ? entry.query : entry.chosen
    const value = chosen === '' && pending ? PLACEHOLDERS[entry.role] ?? '' : chosen
    const color = active ? palette.text : pending ? mix(palette.panel, palette.dim, 0.6) : palette.dim
    const limit = right - metrics.pad
    const used = text(value, x, metrics.header + at(9), color, limit)
    if (active) caret_at(Math.min(limit - metrics.caret, x + used), metrics.header + at(9))
    if (index < COLUMNS - 1) text(ARROW, right - metrics.pad - wide(ARROW), metrics.header + at(9), palette.dim, right, small)
  }

  const footer = (view, y) => {
    const stage = Math.max(0, Math.min(Number(view.stage) || 0, 2))
    const hint = panes_of(view)[1]?.form != null ? FORM_HINT : HINTS[stage]
    fill_rect(frame, width, height, 0, y, width, 1, palette.border)
    text(hint, metrics.pad, y + at(9), palette.dim, width - metrics.pad * 2, small)
  }

  const panes = (view) => {
    const list = panes_of(view)
    list.forEach(pane_field)
    for (let index = 1; index < COLUMNS; index += 1) {
      fill_rect(frame, width, height, col_at(index), metrics.header, 1, metrics.field, palette.border)
    }
    const top = metrics.header + metrics.field
    fill_rect(frame, width, height, 0, top - 1, width, 1, palette.border)
    const active = list.find((entry) => entry.active === true) ?? null
    if (active !== null) rows_of(active, top)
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
