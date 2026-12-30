import { mix } from './theme.js'
export const TOOLTIP_FILL = 0.12, TOOLTIP_INSET = 0.5
const TOOLTIP_GAP_RATIO = 0.5, OPAQUE = 0xff
const tooltip_gap = (layout) => Math.max(1, Math.round((layout.gap ?? 0) * TOOLTIP_GAP_RATIO))
export const tooltip_of = (layout, model) => {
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
const slot_center = (slot) =>
  Number.isFinite(slot.width) ? slot.x + slot.width / 2 : Number.isFinite(slot.size) ? slot.x + slot.size / 2 : slot.x
export const tooltip_box = (atlas, layout, slot, text, width, height, position = 'top') => {
  const bar_width = Math.max(1, width),
    box_width = Math.max(1, Math.min(bar_width, Math.round(atlas.width_of(text) + layout.pad * 2))),
    box_height = Math.max(1, Math.round(layout.line_height + layout.pad)),
    x = Math.max(0, Math.min(bar_width - box_width, Math.round(slot_center(slot) - box_width / 2))),
    gap = tooltip_gap(layout)
  return { x, y: position === 'bottom' ? -(box_height + gap) : height + gap, width: box_width, height: box_height }
}
const glyph_runs = (atlas, text, x, baseline, limit) => {
  const glyphs = []
  let cursor = x
  for (const character of String(text)) {
    const glyph = atlas.glyph(character)
    if (cursor + glyph.advance > limit) break
    if (glyph.width > 0 && glyph.height > 0) {
      glyphs.push({
        x: cursor + glyph.left,
        y: baseline - glyph.top,
        width: glyph.width,
        height: glyph.height,
        cell: glyph.cell,
      })
    }
    cursor += glyph.advance
  }
  return glyphs
}
const fill_frame = (width, height, color) => {
  const frame = new Uint8Array(width * height * 4)
  for (let at = 0; at < frame.length; at += 4) {
    frame[at] = color[2]
    frame[at + 1] = color[1]
    frame[at + 2] = color[0]
    frame[at + 3] = OPAQUE
  }
  return frame
}
const blend_channel = (base, target, alpha) => Math.round(base + (target - base) * alpha)
const draw_glyph = (frame, width, height, atlas, glyph, color) => {
  const cell_x = (glyph.cell % atlas.columns) * atlas.cell, cell_y = Math.floor(glyph.cell / atlas.columns) * atlas.cell
  for (let row = 0; row < glyph.height; row++) {
    const py = glyph.y + row
    if (py < 0 || py >= height) continue
    for (let column = 0; column < glyph.width; column++) {
      const px = glyph.x + column
      if (px < 0 || px >= width) continue
      const coverage = atlas.coverage[(cell_y + row) * atlas.width + cell_x + column]
      if (coverage === 0) continue
      const alpha = coverage / 255, at = (py * width + px) * 4
      frame[at] = blend_channel(frame[at], color[2], alpha)
      frame[at + 1] = blend_channel(frame[at + 1], color[1], alpha)
      frame[at + 2] = blend_channel(frame[at + 2], color[0], alpha)
    }
  }
}
const raster_tooltip = (width, height, atlas, glyphs, fill, text_color) => {
  const frame = fill_frame(width, height, fill)
  for (const glyph of glyphs) draw_glyph(frame, width, height, atlas, glyph, text_color)
  return frame
}
export const tooltip_scene = ({ atlas, layout, model, palette, width, height, position = 'top' }) => {
  const found = tooltip_of(layout, model)
  if (found === null) return null
  const box = tooltip_box(atlas, layout, found.slot, found.text, width, height, position),
    baseline = Math.round((box.height - layout.line_height) * TOOLTIP_INSET) + atlas.ascent,
    glyphs = glyph_runs(atlas, found.text, layout.pad, baseline, box.width - layout.pad),
    fill = mix(palette.panel, palette.text, TOOLTIP_FILL),
    pixels = raster_tooltip(box.width, box.height, atlas, glyphs, fill, palette.text)
  return { text: found.text, box, glyphs, pixels, key: `${found.text}:${box.width}x${box.height}` }
}
