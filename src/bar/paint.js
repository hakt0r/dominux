import { GLYPH_HEIGHT, GLYPH_WIDTH, glyph_rows } from '../backend/font8x8.js'
import { gauge_pitch, gauge_zone } from './geometry.js'
import { clamp01, mix } from './theme.js'

const GLYPH_STEP = GLYPH_WIDTH + 1
const STAMP_GAP = 3
const WORKSPACE_GAP = 3
const TITLE_COLOR = 'dim'
const BAR_MAX = 5
const HISTORY_WIDTH = 256
const HISTORY_DIM = 0.8
const GAUGE_SPACE = 4
const TAU = 6.28318530718
const WHITE = [255, 255, 255]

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

export const draw_text = (frame, width, height, text, x, y, scale, color) => {
  let cursor = x
  for (const character of String(text)) {
    draw_glyph(frame, width, height, character.codePointAt(0), cursor, y, scale, color)
    cursor += GLYPH_STEP * scale
  }
  return cursor - x
}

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

const gauge_pixel = (gauges, index, x, y, width, height, pitch) => {
  const gauge = gauges[index]
  if (gauge === undefined) return null
  const even = (index & 1) === 0
  const radius = height * (even ? 0.29 : 0.17)
  const half = height * (even ? 0.105 : 0.021)
  const center = [width - pitch * Math.floor(index / 2) - pitch / 2, height / 2 - 0.5]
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

const draw_arcs = (frame, width, height, gauges) => {
  if (gauges.length === 0) return
  const pitch = gauge_pitch(height)
  const groups = Math.ceil(gauges.length / 2)
  const start = Math.max(0, width - pitch * groups)
  for (let x = start; x < width; x++) {
    const offset = (width - x) % pitch
    if (offset < GAUGE_SPACE || offset > pitch - GAUGE_SPACE) continue
    const index = Math.floor((width - x) / pitch) * 2
    for (let y = 0; y < height; y++) {
      for (const slot of [index, index + 1]) {
        const pixel = gauge_pixel(gauges, slot, x, y, width, height, pitch)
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

const draw_text_limited = (frame, width, height, text, x, y, scale, color, limit) => {
  let cursor = x
  for (const character of String(text)) {
    if (cursor + GLYPH_WIDTH * scale > limit) break
    draw_glyph(frame, width, height, character.codePointAt(0), cursor, y, scale, color)
    cursor += GLYPH_STEP * scale
  }
  return cursor - x
}

const draw_segments = (frame, width, height, segments, x, y, scale, limit = Infinity) => {
  let cursor = x
  for (const segment of segments) {
    if (cursor + GLYPH_WIDTH * scale > limit) break
    cursor += draw_text_limited(frame, width, height, segment.text, cursor, y, scale, segment.color, limit)
  }
  return cursor
}

const draw_workspaces = (frame, width, height, workspaces, x, y, scale, palette, limit) => {
  let cursor = x
  const underline = Math.max(1, scale)
  for (const workspace of workspaces) {
    if (cursor + GLYPH_WIDTH * scale > limit) break
    const color = workspace.urgent ? palette.bad : workspace.focused ? palette.accent : palette.dim
    const drawn = draw_text_limited(frame, width, height, workspace.label, cursor, y, scale, color, limit)
    if (workspace.focused && drawn > 0) {
      fill_rect(frame, width, height, cursor, y + GLYPH_HEIGHT * scale - underline, drawn - scale, underline, palette.accent)
    }
    cursor += drawn + WORKSPACE_GAP * scale
  }
  return cursor
}

const draw_left = (frame, width, height, model, start, y, scale, palette, limit) => {
  const workspaces = model.workspaces ?? []
  if (workspaces.length === 0) return draw_segments(frame, width, height, model.left ?? [], start, y, scale, limit)
  const workspace_limit = Math.min(limit, start + (limit - start) * 0.5)
  const end = draw_workspaces(frame, width, height, workspaces, start, y, scale, palette, workspace_limit)
  const separator = end + WORKSPACE_GAP * scale
  const separator_width = draw_text_limited(frame, width, height, '|', separator, y, scale, palette.border, limit)
  return draw_segments(frame, width, height, model.left ?? [], separator + separator_width + WORKSPACE_GAP * scale, y, scale, limit)
}

const draw_title = (frame, width, height, title, left, right, y, scale, palette) => {
  if (title === '') return
  const title_width = text_width(title, scale)
  if (title_width > right - left) return
  const x = Math.round(left + (right - left - title_width) / 2)
  draw_text(frame, width, height, title, x, y, scale, palette[TITLE_COLOR])
}

const draw_labels = (frame, width, height, model, scale, palette, right_limit) => {
  const pad = Math.max(3, Math.round(height * 0.16))
  const line_height = GLYPH_HEIGHT * scale
  const y = Math.max(0, Math.floor((height - line_height) / 2))
  const field = BAR_MAX + HISTORY_WIDTH + pad * 2
  const start = width >= 640 ? Math.min(field, Math.max(pad, right_limit - 160)) : pad
  const wide = `${model.day} ${model.clock}`
  const room = right_limit - (start + pad)
  const stamp = text_width(wide, scale) <= room ? wide : model.clock
  const stamp_width = text_width(stamp, scale)
  const stamp_x = right_limit - stamp_width
  const left_end = draw_left(frame, width, height, model, start, y, scale, palette, stamp_x - pad)
  draw_text(frame, width, height, stamp, stamp_x, y, scale, palette.text)
  draw_title(frame, width, height, model.title ?? '', left_end + pad * 2, stamp_x - pad, y, scale, palette)
}

export const paint_frame = (frame, width, height, model, palette, scale = 1, history = null) => {
  draw_background(frame, width, height, palette)
  draw_history(frame, width, height, history, palette)
  draw_arcs(frame, width, height, model.gauges ?? [])
  const pad = Math.max(3, Math.round(height * 0.16))
  draw_labels(frame, width, height, model, scale, palette, width - pad - gauge_zone((model.gauges ?? []).length, height))
  return frame
}

// The GPU shader owns the panel, the history and the arcs; the overlay only
// stamps the identity, workspaces, title and clock into the pixels it leaves free.
export const paint_overlay = (frame, width, height, model, palette, scale = 1) => {
  const pad = Math.max(3, Math.round(height * 0.16))
  draw_labels(frame, width, height, model, scale, palette, width - pad - gauge_zone((model.gauges ?? []).length, height))
  return frame
}
