import { draw_text as bitmap_text, text_width as bitmap_width } from '../bar/bitmap.js'
import { mix, palette_of } from '../bar/theme.js'
import { GLYPH_HEIGHT } from '../backend/font8x8.js'
import { draw_dialog } from './dialog-paint.js'
import { metrics_of } from './metrics.js'
import { fill_box, fill_rect, fill_round_rect } from './raster.js'
import {
  ARROW,
  DIALOG_HINT,
  FORM_HINT,
  glyph_of,
  HINTS,
  KIND_LABELS,
  PANEL_ALPHA,
  PLACEHOLDERS,
  ROLES,
  STAGES,
} from './style.js'
export { metrics_of }
const TONES = Object.freeze({ host: 'violet', command: 'good', folder: 'warn', collection: 'neon', media: 'violet' })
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
const panes_of = (view) => STAGES.map((role, at) => view.panes?.[at] ?? blank_pane(role))
const upper = (text) => String(text ?? '').toUpperCase()

export const create_painter = ({ width, height, theme = {}, typeface = null, small = null, milli = 1000 }) => {
  const palette = palette_of(theme), frame = new Uint8Array(width * height * 4), metrics = metrics_of(milli)
  const scale = metrics.bitmap_scale, at = (value) => Math.round(value * metrics.ratio), line = metrics.line
  const main_line = typeface === null ? GLYPH_HEIGHT * scale : typeface.line_height
  const small_line = small === null ? GLYPH_HEIGHT * scale : small.line_height
  const wide = (value, face = null) => {
    const text = String(value ?? '')
    if (face !== null) return face.width(text)
    return typeface !== null ? typeface.width(text) : bitmap_width(text, scale)
  }
  const text = (value, x, y, color, limit = width, face = null) => {
    if (face !== null) return face.draw(frame, width, height, value, x, y, color, limit)
    if (typeface !== null) return typeface.draw(frame, width, height, value, x, y, color, limit)
    return bitmap_text(frame, width, height, value, x, y, scale, color, limit)
  }
  const fit = (value, room, face = null) => {
    const text_value = String(value ?? '')
    if (room <= 0 || text_value === '') return ''
    if (wide(text_value, face) <= room) return text_value
    const dots = '...', dots_w = wide(dots, face)
    if (room <= dots_w) return ''
    let used = 0, out = ''
    for (const character of text_value) {
      const step = wide(character, face)
      if (used + step + dots_w > room) break
      used += step
      out += character
    }
    return `${out}${dots}`
  }
  const text_fit = (value, x, y, color, limit, face = null) =>
    text(fit(value, limit - x, face), x, y, color, limit, face)
  const right_text = (value, right, y, color, face = null, left = 0) => {
    const fitted = fit(value, right - left, face), x = right - wide(fitted, face)
    return text(fitted, x, y, color, right, face)
  }
  const center_top = (face_line, center) => Math.round(center - face_line / 2)
  const panel = {
    x: metrics.margin,
    y: metrics.margin,
    w: Math.max(0, width - metrics.margin * 2),
    h: Math.max(0, height - metrics.margin * 2),
  }
  const inner_x = panel.x + metrics.pad, inner_w = Math.max(0, panel.w - metrics.pad * 2)
  const inner_right = inner_x + inner_w
  const header_bottom = panel.y + metrics.header, field_bottom = header_bottom + metrics.field
  const footer_y = panel.y + panel.h - metrics.footer
  const header_center = panel.y + (metrics.header - line) / 2
  const field_center = header_bottom + (metrics.field - line) / 2
  const footer_center = footer_y + (metrics.footer + line) / 2
  const divider = (y) =>
    fill_rect(frame, width, height, panel.x + line, y - line, panel.w - line * 2, line, palette.border)
  const header = (view) => {
    divider(header_bottom)
    const title = view.dialog !== null && view.dialog !== undefined ? view.dialog.title : view.title
    const detail = view.dialog !== null && view.dialog !== undefined
      ? `${Number(view.dialog.index) + 1}/${Number(view.dialog.total) || (view.dialog.rows ?? []).length}`
      : view.subtitle
    const dot = Math.max(line, at(3)), height = at(12)
    fill_round_rect(
      frame,
      width,
      height,
      inner_x,
      Math.round(header_center - height / 2),
      dot,
      height,
      dot / 2,
      palette.accent,
    )
    const title_x = inner_x + dot + metrics.gap, title_top = center_top(small_line, header_center)
    text_fit(upper(title), title_x, title_top, palette.accent, inner_right - metrics.gap, small)
    right_text(upper(detail), inner_right, title_top, palette.dim, small, title_x + at(80))
  }
  const chip = (label, x, center, active, pending) => {
    const color = active ? palette.accent : pending ? mix(palette.panel, palette.dim, 0.55) : palette.dim
    const height = small_line + at(8), width_of = wide(label, small) + at(16), y = Math.round(center - height / 2)
    fill_box(
      frame,
      width,
      height,
      x,
      y,
      width_of,
      height,
      at(6),
      mix(palette.panel, color, active ? 0.16 : 0.05),
      mix(palette.panel, color, active ? 0.55 : 0.16),
      line,
    )
    text(label, x + at(8), center_top(small_line, center), color, x + width_of - line, small)
    return width_of
  }
  const caret_at = (x, center) => {
    const top = Math.round(center - metrics.caret_height / 2)
    fill_round_rect(
      frame,
      width,
      height,
      x + at(2),
      top,
      metrics.caret,
      metrics.caret_height,
      metrics.caret / 2,
      palette.accent,
    )
  }
  const col_at = (index, count) => inner_x + Math.round((inner_w * index) / Math.max(1, count))
  const pane_field = (entry, index, count) => {
    const left = col_at(index, count), right = col_at(index + 1, count)
    const active = entry.active === true, pending = entry.pending === true
    if (index > 0) {
      fill_rect(
        frame,
        width,
        height,
        left,
        header_bottom + at(10),
        line,
        metrics.field - at(20) - line,
        mix(palette.panel, palette.border, 0.7),
      )
    }
    if (active) {
      const bar_w = Math.max(line, at(44))
      fill_round_rect(
        frame,
        width,
        height,
        left + metrics.gap,
        field_bottom - line - at(2),
        Math.min(bar_w, right - left - metrics.gap * 2),
        Math.max(line, at(2)),
        line,
        palette.accent,
      )
    }
    const role = ROLES[entry.role] ?? entry.role
    const chip_x = left + (index === 0 ? 0 : metrics.gap)
    const chip_w = chip(upper(role), chip_x, field_center, active, pending)
    const x = chip_x + chip_w + at(10), limit = right - (index === count - 1 ? 0 : metrics.gap)
    const typed = active ? entry.query : entry.chosen, ghost = typed === ''
    const value = ghost ? PLACEHOLDERS[entry.role] ?? '' : typed
    const color = ghost
      ? mix(palette.panel, palette.dim, 0.55)
      : active
      ? palette.text
      : mix(palette.panel, palette.text, 0.72)
    const y = center_top(main_line, field_center)
    if (active && ghost) {
      caret_at(x, field_center)
      text_fit(value, x + metrics.caret + at(4), y, color, limit, null)
    } else {
      const used = text_fit(value, x, y, color, limit, null)
      if (active) caret_at(x + used, field_center)
    }
    if (index < count - 1) {
      const arrow_w = wide(ARROW, small)
      const arrow_right = right - metrics.gap
      right_text(ARROW, arrow_right, center_top(small_line, field_center), palette.dim, small, arrow_right - arrow_w)
    }
  }
  const glyph_tone = (kind) => palette[TONES[kind] ?? 'accent'] ?? palette.accent
  const icon_box = (entry, x, center) => {
    const size = metrics.icon, y = Math.round(center - size / 2)
    fill_box(
      frame,
      width,
      height,
      x,
      y,
      size,
      size,
      at(6),
      mix(palette.panel, palette.text, 0.06),
      mix(palette.panel, palette.text, 0.12),
      line,
    )
    const glyph = glyph_of(entry), color = glyph_tone(entry.kind)
    const glyph_w = wide(glyph, null)
    const gx = x + Math.round((size - glyph_w) / 2)
    text(glyph, gx, center_top(main_line, center), color, x + size, null)
  }
  const empty_state = (entry) => {
    const top = field_bottom, height_of = Math.max(1, footer_y - top), center = top + height_of / 2
    const query = String(entry.query ?? '')
    const title = query === '' ? 'Nothing here yet' : 'No matches'
    const detail = query === '' ? 'Start typing to search' : `Nothing matched "${query}"`
    const room = inner_w
    const first = fit(title, room, null), second = fit(detail, room, small)
    const block = main_line + small_line + at(6), start = Math.round(center - block / 2)
    text(first, inner_x + Math.round((room - wide(first, null)) / 2), start, palette.text, inner_right, null)
    text(
      second,
      inner_x + Math.round((room - wide(second, small)) / 2),
      start + main_line + at(6),
      palette.dim,
      inner_right,
      small,
    )
  }
  const row_meta = (entry, right, center) => {
    const hint = upper(entry.hint), kind = upper(entry.kind)
    const hint_w = hint === '' ? 0 : wide(hint, small), kind_w = kind === '' ? 0 : wide(kind, small)
    const gap = metrics.gap
    let edge = right
    if (hint !== '') {
      right_text(hint, edge, center_top(small_line, center), palette.accent, small, edge - hint_w)
      edge -= hint_w + gap
    }
    if (kind !== '') {
      const kind_color = mix(palette.panel, palette.dim, 0.85)
      right_text(kind, edge, center_top(small_line, center), kind_color, small, edge - kind_w)
      edge -= kind_w + gap
    }
    return edge
  }
  const row = (entry, index, cursor, y) => {
    const selected = index === cursor, top = y, row_h = metrics.row
    const center = top + row_h / 2
    if (selected) {
      const box_x = panel.x + metrics.gap, box_w = panel.w - metrics.gap * 2
      fill_box(
        frame,
        width,
        height,
        box_x,
        top + at(2),
        box_w,
        row_h - at(4),
        at(8),
        mix(palette.panel, palette.text, 0.08),
        mix(palette.panel, palette.accent, 0.38),
        line,
      )
      const bar_w = Math.max(line, at(3)), bar_h = Math.max(line, row_h - at(20))
      fill_round_rect(
        frame,
        width,
        height,
        box_x + at(4),
        Math.round(top + (row_h - bar_h) / 2),
        bar_w,
        bar_h,
        bar_w / 2,
        palette.accent,
      )
    }
    icon_box(entry, inner_x, center)
    const text_x = panel.x + metrics.text_x, meta_right = row_meta(entry, inner_right, center)
    const limit = Math.max(text_x, meta_right - metrics.gap)
    const label = String(entry.label ?? ''), detail = String(entry.detail ?? '')
    if (detail === '') {
      text_fit(label, text_x, center_top(main_line, center), palette.text, limit, null)
      return
    }
    const block = main_line + small_line + at(2), label_top = Math.round(center - block / 2)
    text_fit(label, text_x, label_top, palette.text, limit, null)
    text_fit(detail, text_x, label_top + main_line + at(2), palette.dim, limit, small)
  }
  const form_rows = (form, top) => {
    let y = top
    for (const [index, field] of form.fields.entries()) {
      const selected = index === form.index, row_h = metrics.row, center = y + row_h / 2
      if (selected) {
        const box_x = panel.x + metrics.gap, box_w = panel.w - metrics.gap * 2
        fill_box(
          frame,
          width,
          height,
          box_x,
          y + at(2),
          box_w,
          row_h - at(4),
          at(8),
          mix(palette.panel, palette.text, 0.08),
          mix(palette.panel, palette.accent, 0.38),
          line,
        )
      }
      const label_limit = inner_x + at(150)
      text_fit(
        upper(field.label),
        inner_x,
        center_top(small_line, center),
        selected ? palette.text : palette.dim,
        label_limit,
        small,
      )
      const value = field.secret ? '*'.repeat(String(field.value).length) : String(field.value), x = label_limit + at(8)
      const used = text_fit(value, x, center_top(main_line, center), palette.text, inner_right, null)
      if (selected) caret_at(x + used, center)
      y += row_h
    }
    return y
  }
  const window_of = (count, index, visible) =>
    count <= visible ? 0 : Math.max(0, Math.min(index - visible + 1, count - visible))
  const rows_of = (entry) => {
    if (entry.active !== true) return
    if (entry.form !== null && entry.form !== undefined) return form_rows(entry.form, field_bottom)
    const rows = entry.rows ?? []
    if (rows.length === 0) return empty_state(entry)
    const base = Math.max(0, Number(entry.offset) || 0),
      cursor = Math.max(0, Number(entry.cursor) || 0),
      local_cursor = Math.max(0, Math.min(rows.length - 1, cursor - base)),
      visible = Math.max(1, Math.floor((footer_y - field_bottom) / metrics.row)),
      start = window_of(rows.length, local_cursor, visible)
    for (let at = 0, index = start; at < visible && rows[index] !== undefined; at += 1, index += 1) {
      row(rows[index], base + index, cursor, field_bottom + at * metrics.row)
    }
  }
  const dialog_ctx = {
    frame, width, height, palette, metrics, at, line, panel, inner_x, inner_right, center_top, main_line,
    small_line, small_face: small, text_fit, right_text, wide, fill_box,
  }
  const panes = (view) => {
    if (view.dialog !== null && view.dialog !== undefined) {
      draw_dialog(dialog_ctx, view.dialog, { top: header_bottom, bottom: footer_y })
      return
    }
    const list = panes_of(view).filter((entry) => entry.open !== false)
    list.forEach((entry, index) => pane_field(entry, index, list.length))
    divider(field_bottom)
    const active = list.find((entry) => entry.active === true) ?? null
    if (active !== null) rows_of(active)
  }
  const footer = (view) => {
    divider(footer_y + line)
    const stage = Math.max(0, Math.min(Number(view.stage) || 0, STAGES.length - 1))
    const list = panes_of(view), form = list[1]?.form != null
    const hint = view.dialog !== null && view.dialog !== undefined ? DIALOG_HINT : form ? FORM_HINT : HINTS[stage]
    const y = center_top(small_line, footer_center)
    text_fit(hint, inner_x, y, palette.dim, inner_right - at(120), small)
    const active = view.dialog !== null && view.dialog !== undefined
      ? null
      : list.find((entry) => entry.active === true) ?? null
    if (active === null) return
    const count = Number(active.total ?? active.rows?.length ?? 0), label = KIND_LABELS[stage] ?? 'results'
    right_text(`${count} ${label}`, inner_right, y, palette.dim, small, inner_x + at(180))
  }
  const paint = (view) => {
    frame.fill(0)
    fill_box(
      frame,
      width,
      height,
      panel.x,
      panel.y,
      panel.w,
      panel.h,
      metrics.radius,
      palette.panel,
      palette.border,
      line,
      PANEL_ALPHA,
    )
    header(view)
    panes(view)
    footer(view)
    return frame
  }
  return { frame, paint, palette }
}
