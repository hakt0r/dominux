import { draw_text, text_width } from '../../bar/bitmap.js'
import { mix } from '../../bar/theme.js'
import { clamp01 } from '../numeric.js'
import { bitmap_scale, log_tail, NAVY } from './layout.js'
import { splash_runs } from './runs.js'
const put = (frame, width, x, y, color) => {
  const at = (y * width + x) * 4
  frame[at] = color[2]
  frame[at + 1] = color[1]
  frame[at + 2] = color[0]
  frame[at + 3] = 0xff
}
const box_of = (width, height, x, y, w, h) => ({
  left: Math.max(0, Math.floor(x)),
  top: Math.max(0, Math.floor(y)),
  right: Math.min(width, Math.ceil(x + w)),
  bottom: Math.min(height, Math.ceil(y + h)),
})
const fill_rect = (frame, width, height, x, y, w, h, color) => {
  const { left, top, right, bottom } = box_of(width, height, x, y, w, h)
  for (let row = top; row < bottom; row++) {
    for (let column = left; column < right; column++) put(frame, width, column, row, color)
  }
}
const blend_rect = (frame, width, height, x, y, w, h, color, alpha) => {
  const amount = clamp01(alpha)
  const { left, top, right, bottom } = box_of(width, height, x, y, w, h)
  for (let row = top; row < bottom; row++) {
    for (let column = left; column < right; column++) {
      const at = (row * width + column) * 4
      frame[at] = Math.round(frame[at] * (1 - amount) + color[2] * amount)
      frame[at + 1] = Math.round(frame[at + 1] * (1 - amount) + color[1] * amount)
      frame[at + 2] = Math.round(frame[at + 2] * (1 - amount) + color[0] * amount)
      frame[at + 3] = 0xff
    }
  }
}
const gradient_rect = (frame, width, height, x, y, w, h, from, to) => {
  const { left, top, right, bottom } = box_of(width, height, x, y, w, h), span = Math.max(1, right - left - 1)
  for (let column = left; column < right; column++) {
    const color = mix(from, to, (column - left) / span)
    for (let row = top; row < bottom; row++) put(frame, width, column, row, color)
  }
}
const outline_rect = (frame, width, height, x, y, w, h, thickness, color) => {
  fill_rect(frame, width, height, x, y, w, thickness, color)
  fill_rect(frame, width, height, x, y + h - thickness, w, thickness, color)
  fill_rect(frame, width, height, x, y, thickness, h, color)
  fill_rect(frame, width, height, x + w - thickness, y, thickness, h, color)
}
const width_of = (face, text, size) => face == null ? text_width(text, bitmap_scale(size)) : face.width(text, size)
const segment_width = (face, segments, size) =>
  segments.reduce((total, segment) => total + width_of(face, segment.text, size), 0)
const paint_text = (frame, width, height, face, text, x, y, color, size, limit = Infinity) => {
  if (text === '') return 0
  if (face == null) return draw_text(frame, width, height, text, x, y, bitmap_scale(size), color, limit)
  return face.draw(frame, width, height, text, x, y, color, limit, size)
}
const paint_segments = (frame, width, height, face, segments, x, y, size, limit, palette) => {
  let cursor = x
  for (const segment of segments) {
    if (segment.text !== '') {
      paint_text(
        frame,
        width,
        height,
        face,
        segment.text,
        cursor,
        y,
        palette[segment.tone] ?? palette.text,
        size,
        limit,
      )
    }
    cursor += width_of(face, segment.text, size)
  }
}
const radial_glow = (frame, width, height, cx, cy, radius, color, strength) => {
  const r = Math.max(1, radius)
  const left = Math.max(0, Math.floor(cx - r)), right = Math.min(width, Math.ceil(cx + r))
  const top = Math.max(0, Math.floor(cy - r)), bottom = Math.min(height, Math.ceil(cy + r))
  for (let y = top; y < bottom; y++) {
    const dy = (y - cy) / r
    for (let x = left; x < right; x++) {
      const dx = (x - cx) / r
      const distance = dx * dx + dy * dy
      if (distance >= 1) continue
      const amount = strength * (1 - distance) * (1 - distance), at = (y * width + x) * 4
      frame[at] = Math.min(255, frame[at] + color[2] * amount)
      frame[at + 1] = Math.min(255, frame[at + 1] + color[1] * amount)
      frame[at + 2] = Math.min(255, frame[at + 2] + color[0] * amount)
    }
  }
}
export const build_background = (width, height, palette) => {
  const frame = new Uint8Array(width * height * 4)
  const bottom = mix(palette.bg, NAVY, 0.65)
  for (let y = 0; y < height; y++) {
    const dy = height <= 1 ? 0 : (y / (height - 1) - 0.5) * 2
    const fade = 1 - 0.18 * Math.min(1, dy * dy)
    const color = mix(palette.bg, bottom, height <= 1 ? 0 : y / (height - 1)).map((value) => Math.round(value * fade))
    for (let x = 0; x < width; x++) put(frame, width, x, y, color)
  }
  radial_glow(frame, width, height, width * 0.28, height * 0.1, width * 0.42, palette.accent, 0.16)
  radial_glow(frame, width, height, width * 0.86, height * 0.92, width * 0.3, palette.violet, 0.13)
  return frame
}
const draw_mark = (frame, width, height, layout, palette) => {
  const { x, y, size, offset, third } = layout.mark
  const thickness = Math.max(2, layout.ui(1.5))
  outline_rect(frame, width, height, x, y, size, size, thickness, palette.accent)
  outline_rect(frame, width, height, x + offset, y + offset, size, size, thickness, palette.violet)
  outline_rect(
    frame,
    width,
    height,
    x + third,
    y + third,
    Math.round(size * 0.5),
    Math.round(size * 0.5),
    thickness,
    palette.accent,
  )
}
const draw_panel = (frame, width, height, layout, palette) => {
  const panel = layout.logPanel
  fill_rect(frame, width, height, panel.x, panel.y, panel.width, panel.height, palette.panel)
  outline_rect(frame, width, height, panel.x, panel.y, panel.width, panel.height, 1, palette.border)
  gradient_rect(
    frame,
    width,
    height,
    layout.logTitle.x,
    layout.ruleY,
    layout.log.right - layout.logTitle.x,
    Math.max(1, layout.ui(1)),
    palette.accent,
    palette.violet,
  )
  blend_rect(
    frame,
    width,
    height,
    layout.panel.x,
    layout.header.y + layout.header.height,
    layout.panel.width,
    Math.max(1, layout.ui(1)),
    palette.accent,
    0.32,
  )
}
const draw_progress = (frame, width, height, layout, palette, progress) => {
  const bar = layout.bar
  fill_rect(frame, width, height, bar.x, bar.y, bar.width, bar.height, palette.border)
  const filled = Math.round(bar.width * clamp01(progress))
  if (filled > 0) gradient_rect(frame, width, height, bar.x, bar.y, filled, bar.height, palette.accent, palette.violet)
  if (filled > 0 && filled < bar.width) {
    fill_rect(frame, width, height, bar.x + filled, bar.y, Math.max(1, layout.ui(1)), bar.height, palette.text)
  }
}
const draw_prompt = (frame, width, height, layout, palette) => {
  const box = layout.prompt
  blend_rect(frame, width, height, 0, 0, width, height, palette.bg, 0.42)
  fill_rect(frame, width, height, box.x, box.y, box.width, box.height, mix(palette.panel, palette.bg, 0.1))
  outline_rect(frame, width, height, box.x, box.y, box.width, box.height, Math.max(1, layout.ui(1)), palette.border)
  gradient_rect(
    frame,
    width,
    height,
    box.x,
    box.y,
    box.width,
    Math.max(2, layout.ui(2)),
    palette.accent,
    palette.violet,
  )
}
const draw_highlight = (frame, width, height, layout, palette, count) => {
  if (count <= 0) return
  const top = layout.log.y + (count - 1) * layout.log.lineHeight
  blend_rect(
    frame,
    width,
    height,
    layout.log.x,
    top,
    layout.log.right - layout.log.x,
    layout.log.lineHeight,
    palette.accent,
    0.1,
  )
  const size = Math.max(4, layout.ui(5)), y = top + Math.round((layout.log.lineHeight - size) / 2)
  for (let row = 0; row < size; row++) {
    const half = Math.abs(row - (size - 1) / 2)
    const run = Math.max(1, Math.round(size * (1 - half / (size / 2))))
    fill_rect(frame, width, height, layout.log.x, y + row, run, 1, palette.accent)
  }
}
const position_of = (face, run, segments) => {
  if (segments !== null && run.right !== undefined) {
    return Math.max(0, Math.round(run.right - segment_width(face, segments, run.size)))
  }
  if (run.center !== undefined) return Math.max(0, Math.round(run.center - width_of(face, run.text, run.size) / 2))
  if (run.right !== undefined) return Math.max(0, Math.round(run.right - width_of(face, run.text, run.size)))
  return Math.round(run.x)
}
const draw_run = (frame, width, height, faces, palette, run) => {
  const face = faces[run.face] ?? null
  const segments = run.segments === undefined ? null : run.segments, start = position_of(face, run, segments)
  if (segments === null) {
    paint_text(
      frame,
      width,
      height,
      face,
      run.text,
      start,
      run.y,
      palette[run.tone] ?? palette.text,
      run.size,
      run.limit,
    )
  } else paint_segments(frame, width, height, face, segments, start, run.y, run.size, run.limit, palette)
  return null
}
const is_prompt_run = (run) => run.id.startsWith('prompt') || run.id === 'masked' || run.id === 'hint'
export const render_frame = (frame, width, height, scale, content, faces, palette, text, background) => {
  frame.set(background)
  const drawn = splash_runs({ width, height, scale, content, text, faces })
  draw_mark(frame, width, height, drawn.layout, palette)
  draw_panel(frame, width, height, drawn.layout, palette)
  draw_highlight(frame, width, height, drawn.layout, palette, log_tail(content.lines, drawn.layout.log.lines).length)
  draw_progress(frame, width, height, drawn.layout, palette, content.progress)
  for (const run of drawn.runs) if (!is_prompt_run(run)) draw_run(frame, width, height, faces, palette, run)
  if (content.message != null) {
    draw_prompt(frame, width, height, drawn.layout, palette)
    for (const run of drawn.runs) if (is_prompt_run(run)) draw_run(frame, width, height, faces, palette, run)
  }
  return null
}
