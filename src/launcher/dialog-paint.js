import { mix } from '../bar/theme.js'
const value_text = (entry) => {
  if (entry.kind === 'toggle') return entry.value === true ? '[x]' : '[ ]'
  if (entry.kind === 'action') return ''
  return String(entry.value ?? '')
}
const window_of = (count, index, visible) => {
  if (count <= visible) return 0
  return Math.max(0, Math.min(index - visible + 1, count - visible))
}
export const draw_dialog = (ctx, dialog, box) => {
  const { metrics, palette, at, line, inner_x, inner_right, center_top, main_line, small_line } = ctx
  const rows = Array.isArray(dialog.rows) ? dialog.rows : [],
    visible = Math.max(1, Math.floor((box.bottom - box.top) / metrics.row)),
    start = window_of(rows.length, dialog.index, visible)
  let y = box.top
  for (let offset = 0; offset < visible; offset += 1) {
    const entry = rows[start + offset]
    if (entry === undefined) break
    const selected = start + offset === dialog.index, center = y + metrics.row / 2
    if (selected) {
      ctx.fill_box(
        ctx.frame,
        ctx.width,
        ctx.height,
        ctx.panel.x + metrics.gap,
        y + at(2),
        ctx.panel.w - metrics.gap * 2,
        metrics.row - at(4),
        at(8),
        mix(palette.panel, palette.text, 0.08),
        mix(palette.panel, palette.accent, 0.38),
        line,
      )
    }
    const value = value_text(entry), toggle = entry.kind === 'toggle',
      face = toggle ? ctx.small_face : null,
      room = value === '' ? inner_right : inner_right - Math.max(at(56), ctx.wide(value, face) + at(16))
    const label = String(entry.label ?? ''), detail = String(entry.detail ?? '')
    if (detail === '') {
      ctx.text_fit(label, inner_x, center_top(main_line, center), palette.text, room, null)
    } else {
      const block = main_line + small_line + at(2), top = Math.round(center - block / 2)
      ctx.text_fit(label, inner_x, top, palette.text, room, null)
      ctx.text_fit(detail, inner_x, top + main_line + at(2), palette.dim, room, ctx.small_face)
    }
    if (value !== '') {
      const color = toggle ? (entry.value === true ? palette.accent : palette.dim) : palette.text
      ctx.right_text(
        value,
        inner_right,
        center_top(toggle ? small_line : main_line, center),
        color,
        face,
        room,
      )
    }
    y += metrics.row
  }
  if (rows.length > visible) {
    const label = `${Math.min(rows.length, start + visible)}/${rows.length}`
    ctx.right_text(label, inner_right, box.bottom - small_line, palette.dim, ctx.small_face, inner_right - at(64))
  }
}
