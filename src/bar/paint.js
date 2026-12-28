import { icon_box } from './icons.js'
import { gauge_center } from './geometry.js'
import { clamp01, level_color, mix } from './theme.js'
import { bar_layout, left_gap } from './layout.js'
export { bar_layout }
const TITLE_COLOR = 'dim'
const GLYPH_FADE = 0.18, CLOCK_FADE = 0.7
export const MARQUEE_SPEED = 60, MARQUEE_FADE = 48
const NOTIFY_GLYPH = '󰂚'
const PULSE_HZ = 0.8, PULSE_BASE = 0.2, PULSE_GAIN = 0.3
const GAUGE_GLYPHS = { C: '󰍛', M: '󰑭', T: '󰔑' }
const SEMANTIC_TONES = Object.freeze(['good', 'warn', 'bad'])
const GLYPH_LIMIT = 1024, RECT_LIMIT = 256, ICON_LIMIT = 32, RING_LIMIT = 16, TOOLTIP_FILL = 0.12, TOOLTIP_INSET = 0.5
export const pack = (color) => ((color[0] & 0xff) << 16) | ((color[1] & 0xff) << 8) | (color[2] & 0xff)
const push_glyph = (draws, atlas, character, x, baseline, color, sink = draws.glyphs) => {
  const glyph = atlas.glyph(character)
  if (glyph.width === 0 || glyph.height === 0 || draws.glyphs.length + draws.overlay_glyphs.length >= GLYPH_LIMIT) {
    return glyph.advance
  }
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
  if (draws.rects.length + draws.overlay_rects.length < RECT_LIMIT) sink.push({ x, y, width, height, color })
}
const push_ring = (draws, ring) => {
  if (draws.rings.length < RING_LIMIT) draws.rings.push(ring)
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
      push_rect(
        draws,
        cursor,
        layout.y + layout.line_height - underline,
        Math.max(1, drawn - 1),
        underline,
        pack(palette.accent),
      )
    }
    cursor += drawn + left_gap(layout.line_height)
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
  if (workspaces.length === 0) {
    return emit_segments(draws, atlas, model.left ?? [], layout, baseline, layout.title_right)
  }
  const workspace_limit = Math.min(
    layout.title_right,
    layout.left_start + (layout.title_right - layout.left_start) * 0.5,
  )
  const end = emit_workspaces(draws, atlas, workspaces, { ...layout, title_right: workspace_limit }, palette, baseline)
  const gap = left_gap(layout.line_height), separator = end + gap
  const separator_width = push_text(draws, atlas, '|', separator, baseline, pack(palette.border), layout.title_right)
  return emit_segments(
    draws,
    atlas,
    model.left ?? [],
    { ...layout, left_start: separator + separator_width + gap },
    baseline,
    layout.title_right,
  )
}
const emit_title = (draws, atlas, title, layout, palette, baseline) => {
  const left = layout.title_left, right = layout.title_right
  if (title === '' || right <= left) return
  const title_width = atlas.width_of(title), centered = Math.round(left + (right - left - title_width) / 2)
  push_text(
    draws,
    atlas,
    title,
    title_width <= right - left ? centered : left,
    baseline,
    pack(palette[TITLE_COLOR]),
    right,
  )
}
const emit_element_badge = (draws, atlas, slot, palette, baseline) => {
  if (slot.badge <= 0) return
  const text = String(slot.badge), x = slot.x + Math.max(0, slot.width - atlas.width_of(text))
  push_text(draws, atlas, text, x, baseline, pack(palette.warn), slot.x + slot.width)
}
const emit_elements = (draws, atlas, layout, model, palette, baseline, height) => {
  const marker = Math.max(1, Math.round(layout.line_height * 0.09))
  for (const slot of layout.slots) {
    push_text(draws, atlas, slot.text, slot.x, baseline, pack(palette[slot.tone] ?? palette.text), slot.x + slot.width)
    emit_element_badge(draws, atlas, slot, palette, baseline)
    if (slot.id === (model.active_menu ?? '') && slot.id !== '') {
      push_rect(draws, slot.x, height - marker, slot.width, marker, pack(palette.accent))
    }
  }
}
const emit_icons = (draws, atlas, sni, icons, palette, baseline) => {
  for (let index = 0; index < sni.slots.length; index++) {
    const slot = sni.slots[index], entry = icons[index]
    if (entry === undefined) continue
    if (entry.icon === null || entry.icon === undefined) {
      const overlay = entry.overlay ?? entry.attention ?? null
      if (overlay !== null && overlay !== undefined) {
        push_icon(draws, { x: slot.x, y: sni.y }, overlay, slot.size)
        continue
      }
      const glyph = String(entry.glyph ?? ''), glyph_width = atlas.width_of(glyph)
      push_text(
        draws,
        atlas,
        glyph,
        slot.x + Math.max(0, Math.round((slot.size - glyph_width) / 2)),
        baseline,
        pack(palette[entry.tone] ?? palette.text),
        slot.x + slot.size,
      )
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
    const x = Math.round(gauge_center(index, height, layout.gauge_right).x - atlas.width_of(glyph) / 2)
    push_text(draws, atlas, glyph, x, baseline, color, layout.gauge_right)
  }
}
const emit_rings = (draws, atlas, layout, palette, baseline, height) => {
  const half = Math.max(1, Math.round(height * 0.035))
  for (const slot of layout.slots) {
    if (slot.level === null || slot.level === undefined) continue
    const glyph = atlas.glyph(Array.from(String(slot.text))[0] ?? '')
    if (glyph.width === 0 || glyph.height === 0) continue
    const color = SEMANTIC_TONES.includes(slot.tone) ? palette[slot.tone] : level_color(slot.level, palette)
    push_ring(draws, {
      x: slot.x + glyph.left + glyph.width / 2,
      y: baseline - glyph.top + glyph.height / 2,
      radius: Math.max(glyph.width, glyph.height) / 2 + Math.max(1, Math.round(height * 0.05)),
      half,
      color,
      value: clamp01(slot.level),
    })
  }
}
const emit_notify = (draws, atlas, layout, notify, palette, baseline, time, height) => {
  if (layout.notify === null || notify === null) return
  const glyph_width = atlas.width_of(NOTIFY_GLYPH),
    x = layout.notify.x + Math.max(0, Math.round((layout.notify.size - glyph_width) / 2))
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
  push_text(
    draws,
    atlas,
    NOTIFY_GLYPH,
    x,
    baseline,
    pack(palette[notify.tone] ?? palette.text),
    layout.notify.x + layout.notify.size,
  )
  if (notify.badge > 0) {
    push_text(
      draws,
      atlas,
      String(notify.badge),
      x + Math.round(layout.notify.size * 0.55),
      baseline,
      pack(palette.warn),
      layout.title_right,
    )
  }
}
const emit_clock = (draws, atlas, layout, palette, baseline) => {
  if (layout.clock === '' || layout.history_width === 0) return
  push_text(
    draws,
    atlas,
    layout.clock,
    layout.clock_x,
    baseline,
    pack(mix(palette.panel, palette.text, CLOCK_FADE)),
    layout.history_x + layout.history_limit,
  )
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
  const box_width = Math.min(width, Math.round(atlas.width_of(text) + layout.pad * 2)),
    box_height = Math.min(height, Math.round(layout.line_height + layout.pad))
  return {
    x: Math.max(0, Math.min(width - box_width, Math.round(slot.x - box_width / 2))),
    y: Math.max(0, Math.round((height - box_height) / 2)),
    width: box_width,
    height: box_height,
  }
}
const tooltip_of = (layout, model) => {
  const index = model.hover_gauge
  if (Number.isInteger(index) && index >= 0 && index < layout.gauge_slots.length) {
    const slot = layout.gauge_slots[index], text = String(slot.title ?? '')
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
  const baseline = box.y + Math.round((box.height - layout.line_height) * TOOLTIP_INSET) + atlas.ascent
  push_rect(
    draws,
    box.x,
    box.y,
    box.width,
    box.height,
    pack(mix(palette.panel, palette.text, TOOLTIP_FILL)),
    draws.overlay_rects,
  )
  push_text(
    draws,
    atlas,
    found.text,
    box.x + layout.pad,
    baseline,
    pack(palette.text),
    box.x + box.width - layout.pad,
    draws.overlay_glyphs,
  )
}
export const create_draws = () => ({
  glyphs: [],
  rects: [],
  icons: [],
  rings: [],
  overlay_rects: [],
  overlay_glyphs: [],
})
export const bar_draws = (
  {
    width,
    height,
    model = {},
    palette,
    scale = 1,
    text = null,
    atlas,
    tray = true,
    dock_width = 0,
    layout = null,
    time = 0,
    marquee = null,
  },
) => {
  const placed = layout ?? bar_layout({ width, height, model, scale, tray, dock_width, text }),
    draws = create_draws(),
    baseline = placed.y + atlas.ascent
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
