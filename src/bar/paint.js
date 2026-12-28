import { GLYPH_HEIGHT } from '../backend/font8x8.js'
import { status_metrics } from '../tray/metrics.js'
import { text_width } from './bitmap.js'
import { icon_box } from './icons.js'
import { gauge_center, gauge_centers, gauge_zone } from './geometry.js'
import { clamp01, level_color, mix } from './theme.js'

const TITLE_COLOR = 'dim'
const BAR_MAX = 5
const HISTORY_WIDTH = 256
const GLYPH_FADE = 0.18
const CLOCK_FADE = 0.7
const CLOCK_INSET = 20
const MARQUEE_SPEED = 60
const MARQUEE_FADE = 48
const NOTIFY_GLYPH = '󰂚'
const PULSE_HZ = 0.8
const PULSE_BASE = 0.2
const PULSE_GAIN = 0.3
const AUDIO_GRAPH_WIDTH = 52
const GAUGE_GLYPHS = { C: '󰍛', M: '󰑭', T: '󰔑' }
const SEMANTIC_TONES = Object.freeze(['good', 'warn', 'bad'])
const GLYPH_LIMIT = 1024
const RECT_LIMIT = 256
const ICON_LIMIT = 32
const RING_LIMIT = 16
const TOOLTIP_FILL = 0.12
const TOOLTIP_INSET = 0.5

export const pack = (color) => ((color[0] & 0xff) << 16) | ((color[1] & 0xff) << 8) | (color[2] & 0xff)
export { MARQUEE_SPEED, MARQUEE_FADE }

const metrics_of = (text, scale) => text ?? { line_height: GLYPH_HEIGHT * scale, width: (value) => text_width(value, scale) }

const left_gap = (line_height) => Math.max(2, Math.round(line_height * 0.18))
const width_of_segments = (segments, painter) =>
  segments.reduce((total, segment) => total + painter.width(segment.text), 0)

const width_of_workspaces = (workspaces, painter, gap) =>
  workspaces.reduce((total, workspace) => total + painter.width(workspace.label) + gap, 0) + gap +
  painter.width('|') + gap

const measure_left = (model, painter, left_start) => {
  const workspaces = model.workspaces ?? []
  const segments = model.left ?? []
  if (workspaces.length === 0) return left_start + width_of_segments(segments, painter)
  const gap = left_gap(painter.line_height)
  return left_start + width_of_workspaces(workspaces, painter, gap) + width_of_segments(segments, painter)
}

const clock_of = (model, painter, history_width, scale) => {
  const wide = `${model.day ?? ''} ${model.clock ?? ''}`.trim()
  const room = Math.max(0, BAR_MAX + history_width - Math.round(CLOCK_INSET * scale))
  if (painter.width(wide) <= room) return wide
  return String(model.clock ?? '')
}

const audio_of = (slots, y, line_height, scale) => {
  const slot = slots.find((entry) => entry.id === 'audio') ?? null
  if (slot === null) return null
  const width = Math.min(slot.width, Math.round(AUDIO_GRAPH_WIDTH * scale))
  if (width <= 0) return null
  return { x: slot.x + Math.round((slot.width - width) / 2), y, width, height: line_height }
}

// Left to right: workspaces, identity, the notification bell, the sensor graph
// with the clock over it, the title, SNI icons and the right-aligned providers.
export const bar_layout = ({ width, height, model = {}, scale = 1, tray = true, dock_width = 0, text = null }) => {
  const painter = metrics_of(text, scale)
  const pad = Math.max(3, Math.round(height * 0.16))
  const line_height = painter.line_height
  const y = Math.max(0, Math.floor((height - line_height) / 2))
  const gap = Math.max(4, Math.round(line_height * 0.35))
  const right_limit = width - pad
  const elements = tray ? (model.elements ?? []) : []
  const slots = []
  let cursor = right_limit
  for (let index = elements.length - 1; index >= 0; index--) {
    const element = elements[index]
    const element_width = painter.width(element.text)
    const x = cursor - element_width
    if (x < pad) break
    slots.unshift({
      id: element.id, text: element.text, tone: element.tone,
      level: element.level ?? null, badge: element.badge ?? 0,
      x, width: element_width,
    })
    cursor = x - gap
  }
  const providers_left = cursor
  const band_right = elements.length === 0 ? providers_left : Math.max(pad, providers_left - pad)
  const dock_box = tray && dock_width > 0
    ? { x: Math.max(0, band_right - Math.round(dock_width)), width: Math.max(0, Math.min(Math.round(dock_width), band_right)) }
    : { x: band_right, width: 0 }
  const metrics = status_metrics({ height, dockWidth: dock_box.width })
  const dock = {
    ...dock_box,
    slot_size: metrics.dock_slot,
    gap: metrics.dock_gap,
    capacity: dock_box.width > 0 ? metrics.dock_capacity : 0,
  }
  cursor = dock.width > 0 ? dock.x - pad : band_right
  const icons = tray ? (model.icons ?? []) : []
  const icon_size = metrics.icon_size
  const icon_gap = metrics.icon_gap
  const icon_width = icons.length === 0 ? 0 : icons.length * icon_size + (icons.length - 1) * icon_gap
  const sni_x = Math.max(pad, cursor - icon_width)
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
  const title_right = Math.max(pad, cursor - pad)
  const left_start = pad
  const left_end = Math.min(title_right, measure_left(model, painter, left_start))
  const notify_size = Math.max(line_height, painter.width(NOTIFY_GLYPH))
  const notify = model.notify === null || model.notify === undefined
    ? null
    : { x: Math.min(left_end + gap, title_right), y, size: notify_size, width: notify_size }
  const history_x = (notify === null ? left_end : notify.x + notify.width) + gap
  const room = Math.max(0, title_right - history_x)
  const history_width = room <= BAR_MAX ? 0 : Math.min(HISTORY_WIDTH, Math.floor(room - BAR_MAX))
  const graph_width = history_width === 0 ? 0 : history_width + BAR_MAX
  const graph_right = history_x + graph_width
  const gauges = tray ? (model.gauges ?? []) : []
  const gauge_left = gauges.length === 0 ? graph_right : Math.min(title_right, graph_right + gap)
  const gauge_right = gauge_left + gauge_zone(gauges.length, height)
  const gauge_slots = gauge_centers(gauges.length, height, gauge_right).map((slot, index) => ({
    ...slot,
    label: gauges[index].label,
    title: gauges[index].title ?? gauges[index].label,
  }))
  const title_left = Math.max(left_end, gauges.length === 0 ? graph_right : gauge_right) + gap
  const clock = history_width === 0 ? '' : clock_of(model, painter, history_width, scale)
  const clock_x = history_x + Math.round(CLOCK_INSET * scale)
  return {
    pad, y, line_height, left_start, right_limit, left_end,
    title_left, title_right, history_x, history_width, history_limit: history_width === 0 ? 0 : BAR_MAX + history_width,
    clock, clock_x, clock_width: painter.width(clock), notify, dock, sni, slots,
    providers_left, gauge_left, gauge_right, gauge_slots,
    audio: audio_of(slots, y, line_height, scale),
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

const push_ring = (draws, ring) => {
  if (draws.rings.length >= RING_LIMIT) return
  draws.rings.push(ring)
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

const emit_title = (draws, atlas, title, layout, palette, baseline) => {
  const left = layout.title_left
  const right = layout.title_right
  if (title === '' || right <= left) return
  const title_width = atlas.width_of(title)
  const centered = Math.round(left + (right - left - title_width) / 2)
  const x = title_width <= right - left ? centered : left
  push_text(draws, atlas, title, x, baseline, pack(palette[TITLE_COLOR]), right)
}

const emit_element_badge = (draws, atlas, slot, palette, baseline) => {
  if (slot.badge <= 0) return
  const text = String(slot.badge)
  const x = slot.x + Math.max(0, slot.width - atlas.width_of(text))
  push_text(draws, atlas, text, x, baseline, pack(palette.warn), slot.x + slot.width)
}

const emit_elements = (draws, atlas, layout, model, palette, baseline, height) => {
  const marker = Math.max(1, Math.round(layout.line_height * 0.09))
  for (const slot of layout.slots) {
    const color = palette[slot.tone] ?? palette.text
    push_text(draws, atlas, slot.text, slot.x, baseline, pack(color), slot.x + slot.width)
    emit_element_badge(draws, atlas, slot, palette, baseline)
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
      const overlay = entry.overlay ?? entry.attention ?? null
      if (overlay !== null && overlay !== undefined) {
        push_icon(draws, { x: slot.x, y: sni.y }, overlay, slot.size)
        continue
      }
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

const ring_color = (slot, palette) =>
  SEMANTIC_TONES.includes(slot.tone) ? palette[slot.tone] : level_color(slot.level, palette)

const emit_rings = (draws, atlas, layout, palette, baseline, height) => {
  const half = Math.max(1, Math.round(height * 0.035))
  for (const slot of layout.slots) {
    if (slot.level === null || slot.level === undefined) continue
    const glyph = atlas.glyph(Array.from(String(slot.text))[0] ?? '')
    if (glyph.width === 0 || glyph.height === 0) continue
    push_ring(draws, {
      x: slot.x + glyph.left + glyph.width / 2,
      y: baseline - glyph.top + glyph.height / 2,
      radius: Math.max(glyph.width, glyph.height) / 2 + Math.max(1, Math.round(height * 0.05)),
      half,
      color: ring_color(slot, palette),
      value: clamp01(slot.level),
    })
  }
}

const emit_notify = (draws, atlas, layout, notify, palette, baseline, time, height) => {
  if (layout.notify === null || notify === null) return
  const color = palette[notify.tone] ?? palette.text
  const glyph_width = atlas.width_of(NOTIFY_GLYPH)
  const x = layout.notify.x + Math.max(0, Math.round((layout.notify.size - glyph_width) / 2))
  if (notify.count > 0) {
    const pulse = 0.5 + 0.5 * Math.sin(time * Math.PI * 2 * PULSE_HZ)
    push_ring(draws, {
      x: layout.notify.x + layout.notify.size / 2,
      y: layout.notify.y + layout.notify.size / 2,
      radius: layout.notify.size * 0.48,
      half: Math.max(1, Math.round(height * 0.025)),
      color: mix(palette.panel, palette.neon, PULSE_BASE + PULSE_GAIN * pulse),
      value: 1,
    })
  }
  push_text(draws, atlas, NOTIFY_GLYPH, x, baseline, pack(color), layout.notify.x + layout.notify.size)
  if (notify.badge > 0) {
    const badge = String(notify.badge)
    const badge_x = x + Math.round(layout.notify.size * 0.55)
    push_text(draws, atlas, badge, badge_x, baseline, pack(palette.warn), layout.title_right)
  }
}

const emit_clock = (draws, atlas, layout, palette, baseline) => {
  if (layout.clock === '' || layout.history_width === 0) return
  const color = pack(mix(palette.panel, palette.text, CLOCK_FADE))
  push_text(draws, atlas, layout.clock, layout.clock_x, baseline, color, layout.history_x + layout.history_limit)
}

const fade_at = (x, right, scale) => {
  const span = Math.max(1, Math.round(MARQUEE_FADE * scale))
  return x <= right - span ? 1 : clamp01((right - x) / span)
}

const emit_marquee = (draws, atlas, marquee, layout, palette, baseline, time, scale) => {
  if (marquee === null || marquee.text === '') return false
  const x = layout.title_left + Math.round(Math.max(0, time - marquee.start) * MARQUEE_SPEED * scale)
  if (x >= layout.title_right) return false
  let cursor = x
  for (const character of String(marquee.text)) {
    const advance = atlas.glyph(character).advance
    if (cursor >= layout.title_right) break
    const alpha = fade_at(cursor + advance / 2, layout.title_right, scale)
    if (alpha > 0) push_glyph(draws, atlas, character, cursor, baseline, pack(mix(palette.panel, palette.neon, alpha)))
    cursor += advance
  }
  return true
}

const tooltip_box = (atlas, layout, slot, text, width, height) => {
  const box_width = Math.min(width, Math.round(atlas.width_of(text) + layout.pad * 2))
  const box_height = Math.min(height, Math.round(layout.line_height + layout.pad))
  const x = Math.max(0, Math.min(width - box_width, Math.round(slot.x - box_width / 2)))
  return { x, y: Math.max(0, Math.round((height - box_height) / 2)), width: box_width, height: box_height }
}

const tooltip_of = (layout, model) => {
  const index = model.hover_gauge
  if (Number.isInteger(index) && index >= 0 && index < layout.gauge_slots.length) {
    const slot = layout.gauge_slots[index]
    const text = String(slot.title ?? '')
    if (text !== '') return { slot, text }
  }
  const key = String(model.hover_icon ?? '')
  if (key === '') return null
  const slot = layout.sni.slots.find((entry) => entry.key === key) ?? null
  if (slot === null) return null
  const icon = (model.icons ?? []).find((entry) => String(entry.key ?? '') === key) ?? null
  if (icon === null) return null
  const text = String(icon.tooltip ?? '')
  return text === '' ? null : { slot, text }
}

const emit_tooltip = (draws, atlas, layout, model, palette, height, width) => {
  const found = tooltip_of(layout, model)
  if (found === null) return
  const box = tooltip_box(atlas, layout, found.slot, found.text, width, height)
  const fill = pack(mix(palette.panel, palette.text, TOOLTIP_FILL))
  const baseline = box.y + Math.round((box.height - layout.line_height) * TOOLTIP_INSET) + atlas.ascent
  const limit = box.x + box.width - layout.pad
  push_rect(draws, box.x, box.y, box.width, box.height, fill, draws.overlay_rects)
  push_text(draws, atlas, found.text, box.x + layout.pad, baseline, pack(palette.text), limit, draws.overlay_glyphs)
}

export const create_draws = () => ({ glyphs: [], rects: [], icons: [], rings: [], overlay_rects: [], overlay_glyphs: [] })

export const bar_draws = ({
  width, height, model = {}, palette, scale = 1, text = null, atlas, tray = true, dock_width = 0,
  layout = null, time = 0, marquee = null,
}) => {
  const placed = layout ?? bar_layout({ width, height, model, scale, tray, dock_width, text })
  const draws = create_draws()
  const baseline = placed.y + atlas.ascent
  emit_left(draws, atlas, model, placed, palette, baseline)
  emit_elements(draws, atlas, placed, model, palette, baseline, height)
  emit_icons(draws, atlas, placed.sni, model.icons ?? [], palette, baseline)
  emit_gauge_glyphs(draws, atlas, model.gauges ?? [], placed, palette, baseline, height)
  emit_rings(draws, atlas, placed, palette, baseline, height)
  emit_notify(draws, atlas, placed, model.notify ?? null, palette, baseline, time, height)
  emit_clock(draws, atlas, placed, palette, baseline)
  if (!emit_marquee(draws, atlas, marquee, placed, palette, baseline, time, scale)) {
    emit_title(draws, atlas, model.title ?? '', placed, palette, baseline)
  }
  emit_tooltip(draws, atlas, placed, model, palette, height, width)
  return draws
}
