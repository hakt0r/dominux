import { GLYPH_HEIGHT, GLYPH_WIDTH, glyph_rows } from '../backend/font8x8.js'
import { gauge_pitch, gauge_zone } from './geometry.js'
import { mix, shade } from './theme.js'

const GLYPH_STEP = GLYPH_WIDTH + 1
const GAUGE_SEGMENTS = 5
const GAUGE_BAR_WIDTH = 6
const GAUGE_GAP = 2
const STAMP_GAP = 3
const WORKSPACE_GAP = 3
const TITLE_COLOR = 'dim'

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
      if ((bits & (0x80 >> column)) === 0) continue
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

const draw_background = (frame, width, height, time, palette) => {
  const span = width + 240
  const beam_x = ((time * 0.05) % 1) * span - 120
  const sigma = Math.max(48, width * 0.09)
  const falloff = 2 * sigma * sigma
  const bottom = height - 1
  for (let y = 0; y < height; y++) {
    const depth = height > 1 ? y / (height - 1) : 0
    const base = mix(palette.bg, palette.panel, 0.2 + depth * 0.6)
    const scanline = (y & 3) === 0
    for (let x = 0; x < width; x++) {
      const dx = x - beam_x
      const glow = Math.exp(-(dx * dx) / falloff)
      let color = mix(base, palette.accent, glow * 0.16)
      const ripple = (Math.sin(x * 0.02 + time * 1.4 + y * 0.5) + 1) * 0.5
      color = mix(color, palette.violet, ripple * glow * 0.06)
      if (scanline) color = shade(color, 0.97)
      if (y === bottom) color = mix(color, palette.accent, 0.55)
      write_pixel(frame, width, height, x, y, color)
    }
  }
}

const draw_segments = (frame, width, height, segments, x, y, scale) => {
  let cursor = x
  for (const segment of segments) cursor += draw_text(frame, width, height, segment.text, cursor, y, scale, segment.color)
  return cursor
}

const draw_workspaces = (frame, width, height, workspaces, x, y, scale, palette, limit) => {
  let cursor = x
  const underline = Math.max(1, scale)
  for (const workspace of workspaces) {
    const workspace_width = text_width(workspace.label, scale)
    if (cursor + workspace_width > limit) break
    const color = workspace.urgent ? palette.bad : workspace.focused ? palette.accent : palette.dim
    draw_text(frame, width, height, workspace.label, cursor, y, scale, color)
    if (workspace.focused) {
      fill_rect(frame, width, height, cursor, y + GLYPH_HEIGHT * scale - underline, workspace_width, underline, palette.accent)
    }
    cursor += workspace_width + WORKSPACE_GAP * scale
  }
  return cursor
}

const draw_left = (frame, width, height, model, pad, y, scale, palette) => {
  const workspaces = model.workspaces ?? []
  if (workspaces.length === 0) return draw_segments(frame, width, height, model.left ?? [], pad, y, scale)
  const end = draw_workspaces(frame, width, height, workspaces, pad, y, scale, palette, width * 0.45)
  return draw_segments(frame, width, height, model.left ?? [], end + WORKSPACE_GAP * scale, y, scale)
}

export const gauge_width = (gauge, scale) =>
  text_width(gauge.label, scale) + (GAUGE_GAP + GAUGE_BAR_WIDTH) * scale

const draw_gauge = (frame, width, height, gauge, x, y, scale, palette) => {
  const label_width = draw_text(frame, width, height, gauge.label, x, y, scale, gauge.color)
  const bar_x = x + label_width + GAUGE_GAP * scale
  const bar_width = GAUGE_BAR_WIDTH * scale
  const top = y
  const bottom = y + GLYPH_HEIGHT * scale
  const gap = Math.max(1, scale)
  const span = bottom - top
  const segment_height = Math.max(1, Math.floor((span - gap * (GAUGE_SEGMENTS - 1)) / GAUGE_SEGMENTS))
  const filled = Math.round(gauge.value * GAUGE_SEGMENTS)
  for (let index = 0; index < GAUGE_SEGMENTS; index++) {
    const segment_y = bottom - (index + 1) * segment_height - index * gap
    const color = index < filled ? gauge.color : palette.border
    fill_rect(frame, width, height, bar_x, segment_y, bar_width, segment_height, color)
  }
  return gauge_width(gauge, scale)
}

const draw_gauges = (frame, width, height, gauges, right, y, scale, palette) => {
  let cursor = right
  for (let index = gauges.length - 1; index >= 0; index--) {
    const gauge = gauges[index]
    cursor -= gauge_width(gauge, scale)
    draw_gauge(frame, width, height, gauge, cursor, y, scale, palette)
    cursor -= STAMP_GAP * scale
  }
  return cursor
}

const draw_stamp = (frame, width, height, model, right, y, scale, palette, left_limit = 0) => {
  const wide = text_width(`${model.day} ${model.clock}`, scale)
  const stamp = right - wide >= left_limit ? `${model.day} ${model.clock}` : model.clock
  const stamp_width = text_width(stamp, scale)
  if (right - stamp_width < left_limit) return right
  draw_text(frame, width, height, stamp, right - stamp_width, y, scale, palette.text)
  return right - stamp_width
}

const draw_title = (frame, width, height, title, left, right, y, scale, palette) => {
  if (title === '') return
  const title_width = text_width(title, scale)
  if (title_width > right - left) return
  const x = Math.round(left + (right - left - title_width) / 2)
  draw_text(frame, width, height, title, x, y, scale, palette[TITLE_COLOR])
}

export const paint_frame = (frame, width, height, model, time, palette, scale = 1) => {
  draw_background(frame, width, height, time, palette)
  const pad = Math.max(3, Math.round(height * 0.16))
  const line_height = GLYPH_HEIGHT * scale
  const y = Math.max(0, Math.floor((height - line_height) / 2))
  const left_end = draw_left(frame, width, height, model, pad, y, scale, palette)
  let right = draw_stamp(frame, width, height, model, width - pad, y, scale, palette, left_end + pad)
  right = draw_gauges(frame, width, height, model.gauges ?? [], right - pad * STAMP_GAP, y, scale, palette)
  draw_title(frame, width, height, model.title ?? '', left_end + pad * 2, right - pad, y, scale, palette)
  return frame
}

// The GPU shader owns the animated field and the gauge arcs; the overlay only
// stamps the identity, the title and the clock into the pixels it leaves free.
export const paint_overlay = (frame, width, height, model, palette, scale = 1) => {
  const pad = Math.max(3, Math.round(height * 0.16))
  const line_height = GLYPH_HEIGHT * scale
  const y = Math.max(0, Math.floor((height - line_height) / 2))
  const right_limit = width - pad - gauge_zone((model.gauges ?? []).length, height)
  const left_end = draw_left(frame, width, height, model, pad, y, scale, palette)
  const stamp = draw_stamp(frame, width, height, model, right_limit, y, scale, palette, left_end + pad)
  draw_title(frame, width, height, model.title ?? '', left_end + pad * 2, stamp - pad, y, scale, palette)
  return frame
}
