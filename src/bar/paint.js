import { GLYPH_HEIGHT } from '../backend/font8x8.js'
import { bitmap_source, text_width } from './bitmap.js'
import { icon_box } from './icons.js'
import { gauge_center, gauge_centers, gauge_zone } from './geometry.js'
import { mix } from './theme.js'

const TITLE_COLOR = 'dim'
const BAR_MAX = 5
const HISTORY_WIDTH = 256
const GLYPH_FADE = 0.18
const GAUGE_GLYPHS = { C: '󰍛', M: '󰑭', N: '󰖩', B: '󰁹', T: '󰔑' }
const GLYPH_LIMIT = 1024
const RECT_LIMIT = 256
const ICON_LIMIT = 32
const TOOLTIP_FILL = 0.12
const TOOLTIP_INSET = 0.5

export const pack = (color) => ((color[0] & 0xff) << 16) | ((color[1] & 0xff) << 8) | (color[2] & 0xff)

const metrics_of = (text, scale) => text ?? { line_height: GLYPH_HEIGHT * scale, width: (value) => text_width(value, scale) }

// The right side reads, right to left: the provider tab strip, the gauge arcs,
// the clock, the dock rectangle, then the docked SNI icons. Providers own the
// edge because they are the elements a click opens a menu from.
export const bar_layout = ({ width, height, model = {}, scale = 1, tray = true, dock_width = 0, text = null }) => {
  const painter = metrics_of(text, scale)
  const pad = Math.max(3, Math.round(height * 0.16))
  const line_height = painter.line_height
  const y = Math.max(0, Math.floor((height - line_height) / 2))
  const field = BAR_MAX + HISTORY_WIDTH + pad * 2
  const right_limit = width - pad
  const left_start = width >= 640 ? Math.min(field, Math.max(pad, right_limit - 160)) : pad
  const elements = tray ? (model.elements ?? []) : []
  const gap = Math.max(4, Math.round(line_height * 0.35))
  const slots = []
  let cursor = right_limit
  for (let index = elements.length - 1; index >= 0; index--) {
    const element = elements[index]
    const element_width = painter.width(element.text)
    const x = cursor - element_width
    if (x < left_start + pad) break
    slots.unshift({ id: element.id, text: element.text, tone: element.tone, x, width: element_width })
    cursor = x - gap
  }
  const providers_left = cursor
  const gauges = tray ? (model.gauges ?? []) : []
  const gauge_right = Math.max(left_start, providers_left - (elements.length === 0 ? 0 : pad))
  const gauge_left = Math.max(left_start, gauge_right - gauge_zone(gauges.length, height))
  const gauge_slots = gauge_centers(gauges.length, height, gauge_right).map((slot, index) => ({
    ...slot,
    label: gauges[index].label,
    title: gauges[index].title ?? gauges[index].label,
  }))
  const wide = `${model.day ?? ''} ${model.clock ?? ''}`
  const stamp_fits = painter.width(wide) <= gauge_left - (left_start + pad)
  const clock = width >= 640 && stamp_fits ? wide : String(model.clock ?? '')
  const clock_width = painter.width(clock)
  const clock_x = Math.max(left_start, Math.max(0, gauge_left - pad - clock_width))
  cursor = Math.max(left_start, clock_x - pad)
  const dock = tray && dock_width > 0
    ? { x: Math.max(0, cursor - Math.round(dock_width)), width: Math.max(0, Math.min(Math.round(dock_width), cursor)) }
    : { x: cursor, width: 0 }
  if (dock.width > 0) cursor = dock.x - pad
  const icons = tray ? (model.icons ?? []) : []
  const icon_size = Math.max(12, height - 8)
  const icon_gap = Math.max(3, Math.round(icon_size * 0.3))
  const icon_width = icons.length === 0 ? 0 : icons.length * icon_size + (icons.length - 1) * icon_gap
  const sni_x = Math.max(left_start, cursor - icon_width)
  const sni = {
    x: sni_x,
    width: icons.length === 0 ? 0 : Math.max(0, cursor - sni_x),
    size: icon_size,
    y: Math.max(0, Math.floor((height - icon_size) / 2)),
    slots: icons.map((entry, index) => ({
      key: String(entry.key ?? ''),
      x: sni_x + index * (icon_size + icon_gap),
      size: icon_size,
    })),
  }
  if (sni.width > 0) cursor = sni.x - pad
  return {
    pad, y, line_height, left_start, right_limit, clock, clock_x, clock_width,
    dock, sni, slots, providers_left, gauge_left, gauge_right, gauge_slots,
    title_right: Math.max(left_start, cursor - pad),
  }
}

const push_glyph = (draws, atlas, character, x, baseline, color, sink = draws.glyphs) => {
  const glyph = atlas.glyph(character)
  if (glyph.width === 0 || glyph.height === 0) return glyph.advance
  if (draws.glyphs.length + draws.overlay_glyphs.length >= GLYPH_LIMIT) return glyph.advance
  sink.push({
    x: x + glyph.left,
    y: baseline - glyph.top,
    width: glyph.width,
    height: glyph.height,
    cell: glyph.cell,
    color,
  })
  return glyph.advance
}

const push_text = (draws, atlas, value, x, baseline, color, limit = Infinity, sink = draws.glyphs) => {
  let cursor = x
  for (const character of String(value ?? '')) {
    const advance = atlas.glyph(character).advance
    if (cursor + advance > limit) break
    push_glyph(draws, atlas, character, cursor, baseline, color, sink)
    cursor += advance
  }
  return cursor - x
}

const push_rect = (draws, x, y, width, height, color, sink = draws.rects) => {
  if (draws.rects.length + draws.overlay_rects.length >= RECT_LIMIT) return
  sink.push({ x, y, width, height, color })
}

const push_icon = (draws, slot, icon, size) => {
  if (draws.icons.length >= ICON_LIMIT) return
  const box = icon_box(icon, slot.x, slot.y, size)
  if (box === null) return
  draws.icons.push({
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    source_width: icon.width,
    source_height: icon.height,
    rgba: icon.rgba,
  })
}

const emit_workspaces = (draws, atlas, workspaces, layout, palette, baseline) => {
  let cursor = layout.left_start
  const underline = Math.max(1, Math.round(layout.line_height * 0.06))
  for (const workspace of workspaces) {
    if (cursor >= layout.title_right) break
    const color = pack(workspace.urgent ? palette.bad : workspace.focused ? palette.accent : palette.dim)
    const drawn = push_text(draws, atlas, workspace.label, cursor, baseline, color, layout.title_right)
    if (workspace.focused && drawn > 0) {
      push_rect(draws, cursor, layout.y + layout.line_height - underline, Math.max(1, drawn - 1), underline, pack(palette.accent))
    }
    cursor += drawn + Math.max(2, Math.round(layout.line_height * 0.18))
  }
  return cursor
}

const emit_segments = (draws, atlas, segments, layout, baseline, limit) => {
  let cursor = layout.left_start
  for (const segment of segments) {
    if (cursor >= limit) break
    cursor += push_text(draws, atlas, segment.text, cursor, baseline, pack(segment.color), limit)
  }
  return cursor
}

const emit_left = (draws, atlas, model, layout, palette, baseline) => {
  const workspaces = model.workspaces ?? []
  if (workspaces.length === 0) return emit_segments(draws, atlas, model.left ?? [], layout, baseline, layout.title_right)
  const workspace_limit = Math.min(layout.title_right, layout.left_start + (layout.title_right - layout.left_start) * 0.5)
  const end = emit_workspaces(draws, atlas, workspaces, { ...layout, title_right: workspace_limit }, palette, baseline)
  const gap = Math.max(2, Math.round(layout.line_height * 0.18))
  const separator = end + gap
  const separator_width = push_text(draws, atlas, '|', separator, baseline, pack(palette.border), layout.title_right)
  return emit_segments(draws, atlas, model.left ?? [], { ...layout, left_start: separator + separator_width + gap }, baseline, layout.title_right)
}

const emit_title = (draws, atlas, title, left, right, layout, palette, baseline) => {
  if (title === '' || right <= left) return
  const title_width = atlas.width_of(title)
  const centered = Math.round(left + (right - left - title_width) / 2)
  const x = title_width <= right - left ? centered : left
  push_text(draws, atlas, title, x, baseline, pack(palette[TITLE_COLOR]), right)
}

const emit_elements = (draws, atlas, layout, model, palette, baseline, height) => {
  const marker = Math.max(1, Math.round(layout.line_height * 0.09))
  for (const slot of layout.slots) {
    const color = palette[slot.tone] ?? palette.text
    push_text(draws, atlas, slot.text, slot.x, baseline, pack(color), slot.x + slot.width)
    if (slot.id === (model.active_menu ?? '') && slot.id !== '') {
      push_rect(draws, slot.x, height - marker, slot.width, marker, pack(palette.accent))
    }
  }
}

const emit_icons = (draws, atlas, sni, icons, palette, baseline) => {
  for (let index = 0; index < sni.slots.length; index++) {
    const slot = sni.slots[index]
    const entry = icons[index]
    if (entry === undefined) continue
    if (entry.icon === null || entry.icon === undefined) {
      const glyph = String(entry.glyph ?? '')
      const color = palette[entry.tone] ?? palette.text
      const glyph_width = atlas.width_of(glyph)
      push_text(draws, atlas, glyph, slot.x + Math.max(0, Math.round((slot.size - glyph_width) / 2)), baseline, pack(color), slot.x + slot.size)
      continue
    }
    push_icon(draws, { x: slot.x, y: sni.y }, entry.icon, slot.size)
  }
}

const emit_gauge_glyphs = (draws, atlas, gauges, layout, palette, baseline, height) => {
  const color = pack(mix(palette.panel, palette.text, GLYPH_FADE))
  for (let index = 0; index < gauges.length; index++) {
    const glyph = GAUGE_GLYPHS[gauges[index].label]
    if (glyph === undefined) continue
    const center = gauge_center(index, height, layout.gauge_right).x
    const x = Math.round(center - atlas.width_of(glyph) / 2)
    push_text(draws, atlas, glyph, x, baseline, color, layout.gauge_right)
  }
}

const tooltip_box = (atlas, layout, slot, text, width, height) => {
  const box_width = Math.min(width, Math.round(atlas.width_of(text) + layout.pad * 2))
  const box_height = Math.min(height, Math.round(layout.line_height + layout.pad))
  const x = Math.max(0, Math.min(width - box_width, Math.round(slot.x - box_width / 2)))
  return { x, y: Math.max(0, Math.round((height - box_height) / 2)), width: box_width, height: box_height }
}

const emit_tooltip = (draws, atlas, layout, model, palette, height, width) => {
  const index = model.hover_gauge
  if (!Number.isInteger(index) || index < 0 || index >= layout.gauge_slots.length) return
  const slot = layout.gauge_slots[index]
  const text = String(slot.title ?? '')
  if (text === '') return
  const box = tooltip_box(atlas, layout, slot, text, width, height)
  const fill = pack(mix(palette.panel, palette.text, TOOLTIP_FILL))
  const baseline = box.y + Math.round((box.height - layout.line_height) * TOOLTIP_INSET) + atlas.ascent
  const limit = box.x + box.width - layout.pad
  push_rect(draws, box.x, box.y, box.width, box.height, fill, draws.overlay_rects)
  push_text(draws, atlas, text, box.x + layout.pad, baseline, pack(palette.text), limit, draws.overlay_glyphs)
}

export const create_draws = () => ({ glyphs: [], rects: [], icons: [], overlay_rects: [], overlay_glyphs: [] })

export const bar_draws = ({
  width, height, model = {}, palette, scale = 1, text = null, atlas, tray = true, dock_width = 0, layout = null,
}) => {
  const placed = layout ?? bar_layout({ width, height, model, scale, tray, dock_width, text })
  const draws = create_draws()
  const baseline = placed.y + atlas.ascent
  const left_end = emit_left(draws, atlas, model, placed, palette, baseline)
  emit_elements(draws, atlas, placed, model, palette, baseline, height)
  emit_icons(draws, atlas, placed.sni, model.icons ?? [], palette, baseline)
  push_text(draws, atlas, placed.clock, placed.clock_x, baseline, pack(palette.text))
  emit_title(draws, atlas, model.title ?? '', left_end + placed.pad * 2, placed.title_right, placed, palette, baseline)
  emit_gauge_glyphs(draws, atlas, model.gauges ?? [], placed, palette, baseline, height)
  emit_tooltip(draws, atlas, placed, model, palette, height, width)
  return draws
}
