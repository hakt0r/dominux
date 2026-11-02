import { GLYPH_HEIGHT, GLYPH_WIDTH, glyph_rows } from '../backend/font8x8.js'
import { draw_icon } from './icons.js'
import { gauge_pitch, gauge_zone } from './geometry.js'
import { clamp01, mix } from './theme.js'

const GLYPH_STEP = GLYPH_WIDTH + 1
const TITLE_COLOR = 'dim'
const BAR_MAX = 5
const HISTORY_WIDTH = 256
const HISTORY_DIM = 0.8
const GAUGE_SPACE = 4
const TAU = 6.28318530718
const WHITE = [255, 255, 255]
const GLYPH_FADE = 0.18
const GAUGE_GLYPHS = { C: '󰍛', M: '󰑭', N: '󰖩', B: '󰁹', T: '󰔑' }

const length_of = (text) => Array.from(String(text)).length

export const text_width = (text, scale) => length_of(text) * GLYPH_STEP * scale

const write_pixel = (frame, width, height, x, y, color) => {
  if (x < 0 || y < 0 || x >= width || y >= height) return
  const at = (y * width + x) * 4
  frame[at] = color[2]
  frame[at + 1] = color[1]
  frame[at + 2] = color[0]
  frame[at + 3] = 0xff
}

const fill_rect = (frame, width, height, x, y, w, h, color) => {
  for (let row = y; row < y + h; row++) {
    for (let column = x; column < x + w; column++) write_pixel(frame, width, height, column, row, color)
  }
}

const draw_glyph = (frame, width, height, code, x, y, scale, color) => {
  const rows = glyph_rows(code)
  for (let row = 0; row < GLYPH_HEIGHT; row++) {
    const bits = rows[row]
    if (bits === 0) continue
    for (let column = 0; column < GLYPH_WIDTH; column++) {
      if ((bits & (1 << column)) === 0) continue
      fill_rect(frame, width, height, x + column * scale, y + row * scale, scale, scale, color)
    }
  }
}

const draw_text_limited = (frame, width, height, text, x, y, scale, color, limit) => {
  let cursor = x
  for (const character of String(text)) {
    if (cursor + GLYPH_WIDTH * scale > limit) break
    draw_glyph(frame, width, height, character.codePointAt(0), cursor, y, scale, color)
    cursor += GLYPH_STEP * scale
  }
  return cursor - x
}

export const draw_text = (frame, width, height, text, x, y, scale, color, limit = Infinity) =>
  draw_text_limited(frame, width, height, text, x, y, scale, color, limit)

// shaderbar's field: a five-pixel current bar per row followed by a 256-column
// fading history, tinted by (x, y, 1).
const draw_history = (frame, width, height, history, palette) => {
  if (history === null || history === undefined) return
  const columns = history.columns
  const rows = history.rows
  const span = Math.min(BAR_MAX + HISTORY_WIDTH, width)
  for (let y = 0; y < height; y++) {
    const row = Math.min(rows - 1, Math.floor((y * rows) / height))
    const base = row * columns
    for (let x = 0; x < span; x++) {
      if (x < BAR_MAX) {
        const value = history.data[base + history.head]
        if (x >= BAR_MAX - BAR_MAX * value) {
          write_pixel(frame, width, height, x, y, mix(palette.panel, WHITE, value))
        }
        continue
      }
      const index = x - BAR_MAX
      if (index >= columns) break
      const column = (columns + history.head - index) % columns
      const value = history.data[base + column]
      const fade = 1 - index / columns
      const alpha = value * fade * HISTORY_DIM
      if (alpha <= 0) continue
      const tint = [
        Math.min(255, Math.round((x / columns) * 255)),
        Math.min(255, Math.round((y / height) * 255)),
        255,
      ]
      write_pixel(frame, width, height, x, y, mix(palette.panel, tint, alpha))
    }
  }
}

const gauge_pixel = (gauges, index, x, y, right, height, pitch) => {
  const gauge = gauges[index]
  if (gauge === undefined) return null
  const even = (index & 1) === 0
  const radius = height * (even ? 0.29 : 0.17)
  const half = height * (even ? 0.105 : 0.021)
  const center = [right - pitch * Math.floor(index / 2) - pitch / 2, height / 2 - 0.5]
  const distance = Math.hypot(x - center[0], center[1] - y)
  const blend = 1.2
  const edge0 = radius + half
  const edge1 = radius - half
  const outside = clamp01((distance - (edge1 - blend)) / (2 * blend))
  const inside = clamp01((distance - (edge0 - blend)) / (2 * blend))
  let angle = Math.atan2(center[1] - y, -(x - center[0])) + TAU / 4
  if (angle < 0) angle += TAU
  const within = angle <= gauge.value * TAU ? 1 : 0
  const alpha = outside * (1 - inside) * within
  return alpha <= 0 ? null : { alpha, color: gauge.color }
}

const draw_arcs = (frame, width, height, gauges, right = width) => {
  if (gauges.length === 0) return
  const pitch = gauge_pitch(height)
  const groups = Math.ceil(gauges.length / 2)
  const start = Math.max(0, right - pitch * groups)
  for (let x = start; x < right; x++) {
    const offset = (right - x) % pitch
    if (offset < GAUGE_SPACE || offset > pitch - GAUGE_SPACE) continue
    const index = Math.floor((right - x) / pitch) * 2
    for (let y = 0; y < height; y++) {
      for (const slot of [index, index + 1]) {
        const pixel = gauge_pixel(gauges, slot, x, y, right, height, pitch)
        if (pixel === null) continue
        const at = (y * width + x) * 4
        const current = [frame[at + 2], frame[at + 1], frame[at]]
        write_pixel(frame, width, height, x, y, mix(current, pixel.color, pixel.alpha))
      }
    }
  }
}

const draw_background = (frame, width, height, palette) => {
  fill_rect(frame, width, height, 0, 0, width, height, palette.panel)
}

const bitmap_text = (scale) => ({
  line_height: GLYPH_HEIGHT * scale,
  width: (text) => text_width(text, scale),
  draw: (frame, width, height, text, x, y, color, limit = Infinity) =>
    draw_text(frame, width, height, text, x, y, scale, color, limit),
})

const draw_segments = (frame, width, height, segments, x, y, text, limit = Infinity) => {
  let cursor = x
  for (const segment of segments) {
    if (cursor >= limit) break
    cursor += text.draw(frame, width, height, segment.text, cursor, y, segment.color, limit)
  }
  return cursor
}

const section_gap = (text) => Math.max(2, Math.round(text.line_height * 0.18))

const draw_workspaces = (frame, width, height, workspaces, x, y, text, palette, limit) => {
  let cursor = x
  const underline = Math.max(1, Math.round(text.line_height * 0.06))
  for (const workspace of workspaces) {
    if (cursor >= limit) break
    const color = workspace.urgent ? palette.bad : workspace.focused ? palette.accent : palette.dim
    const drawn = text.draw(frame, width, height, workspace.label, cursor, y, color, limit)
    if (workspace.focused && drawn > 0) {
      fill_rect(frame, width, height, cursor, y + text.line_height - underline, Math.max(1, drawn - 1), underline, palette.accent)
    }
    cursor += drawn + section_gap(text)
  }
  return cursor
}

const draw_left = (frame, width, height, model, start, y, text, palette, limit) => {
  const workspaces = model.workspaces ?? []
  if (workspaces.length === 0) return draw_segments(frame, width, height, model.left ?? [], start, y, text, limit)
  const workspace_limit = Math.min(limit, start + (limit - start) * 0.5)
  const end = draw_workspaces(frame, width, height, workspaces, start, y, text, palette, workspace_limit)
  const separator = end + section_gap(text)
  const separator_width = text.draw(frame, width, height, '|', separator, y, palette.border, limit)
  return draw_segments(frame, width, height, model.left ?? [], separator + separator_width + section_gap(text), y, text, limit)
}

const draw_title = (frame, width, height, title, left, right, y, text, palette) => {
  if (title === '' || right <= left) return
  const title_width = text.width(title)
  const centered = Math.round(left + (right - left - title_width) / 2)
  const x = title_width <= right - left ? centered : left
  text.draw(frame, width, height, title, x, y, palette[TITLE_COLOR], right)
}

const draw_elements = (frame, width, height, slots, y, text, palette, active) => {
  const marker = Math.max(1, Math.round(text.line_height * 0.09))
  for (const slot of slots) {
    const color = palette[slot.tone] ?? palette.text
    text.draw(frame, width, height, slot.text, slot.x, y, color, slot.x + slot.width)
    if (slot.id === active && slot.id !== '') {
      fill_rect(frame, width, height, slot.x, height - marker, slot.width, marker, palette.accent)
    }
  }
}

// The right side reads, right to left: the provider tab strip, the gauge arcs,
// the clock, the dock rectangle, then the docked SNI icons. Providers own the
// edge because they are the elements a click opens a menu from.
export const bar_layout = ({ width, height, model = {}, scale = 1, tray = true, dock_width = 0, text = null }) => {
  const painter = text ?? bitmap_text(scale)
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
    dock, sni, slots, providers_left, gauge_right, title_right: Math.max(left_start, cursor - pad),
  }
}

const draw_icons = (frame, width, height, sni, icons, text, palette) => {
  for (let index = 0; index < sni.slots.length; index++) {
    const slot = sni.slots[index]
    const entry = icons[index]
    if (entry === undefined) continue
    if (entry.icon === null || entry.icon === undefined) {
      const glyph = String(entry.glyph ?? '')
      const color = palette[entry.tone] ?? palette.text
      const glyph_width = text.width(glyph)
      const y = Math.max(0, Math.floor((height - text.line_height) / 2))
      text.draw(frame, width, height, glyph, slot.x + Math.max(0, Math.round((slot.size - glyph_width) / 2)), y, color, slot.x + slot.size)
      continue
    }
    draw_icon(frame, width, height, entry.icon, slot.x, sni.y, slot.size)
  }
}

const draw_gauge_glyphs = (frame, width, height, gauges, layout, painter, palette) => {
  const pitch = gauge_pitch(height)
  const y = Math.max(0, Math.floor((height - painter.line_height) / 2))
  const color = mix(palette.panel, palette.text, GLYPH_FADE)
  for (let index = 0; index < gauges.length; index++) {
    const glyph = GAUGE_GLYPHS[gauges[index].label]
    if (glyph === undefined) continue
    const center = layout.gauge_right - pitch * Math.floor(index / 2) - pitch / 2
    const x = Math.round(center - painter.width(glyph) / 2)
    painter.draw(frame, width, height, glyph, x, y, color, layout.gauge_right)
  }
}

const draw_labels = (frame, width, height, model, scale, palette, options, placed = null) => {
  const painter = options.text ?? bitmap_text(scale)
  const layout = placed ?? bar_layout({ width, height, model, scale, ...options, text: painter })
  const left_end = draw_left(frame, width, height, model, layout.left_start, layout.y, painter, palette, layout.title_right)
  draw_elements(frame, width, height, layout.slots, layout.y, painter, palette, model.active_menu ?? '')
  draw_icons(frame, width, height, layout.sni, model.icons ?? [], painter, palette)
  painter.draw(frame, width, height, layout.clock, layout.clock_x, layout.y, palette.text)
  const title_left = left_end + layout.pad * 2
  draw_title(frame, width, height, model.title ?? '', title_left, layout.title_right, layout.y, painter, palette)
  if (options.text !== null && options.text !== undefined) {
    draw_gauge_glyphs(frame, width, height, model.gauges ?? [], layout, painter, palette)
  }
}

export const paint_frame = (
  frame, width, height, model, palette, scale = 1, history = null, options = {},
) => {
  const painter = options.text ?? bitmap_text(scale)
  const layout = bar_layout({ width, height, model, scale, ...options, text: painter })
  draw_background(frame, width, height, palette)
  draw_history(frame, width, height, history, palette)
  draw_arcs(frame, width, height, model.gauges ?? [], layout.gauge_right)
  draw_labels(frame, width, height, model, scale, palette, options, layout)
  return frame
}

// The GPU shader owns the panel, the history and the arcs; the overlay only
// stamps the identity, workspaces, title, providers, clock into free pixels.
export const paint_overlay = (frame, width, height, model, palette, scale = 1, options = {}) => {
  const painter = options.text ?? bitmap_text(scale)
  const layout = bar_layout({ width, height, model, scale, ...options, text: painter })
  draw_arcs(frame, width, height, model.gauges ?? [], layout.gauge_right)
  draw_labels(frame, width, height, model, scale, palette, options, layout)
  return frame
}
