// paint — the greeter's own renderer, matching the boot splash: the same
// palette, bundled face, mark and gradient. It paints a BGRA frame; no HTML,
// no toolkit, no window.

import { draw_text as bitmap_text, text_width as bitmap_width } from '../bar/bitmap.js'
import { mix, palette_of } from '../bar/theme.js'
import { greeter_layout, greeter_runs } from './layout.js'
import { MENU_ITEMS, masked_of } from './model.js'

const NAVY = [13, 19, 42]

const bitmap_scale = (size) => Math.max(1, Math.round(size / 8))

const write_pixel = (frame, width, x, y, color) => {
  const at = (y * width + x) * 4
  frame[at] = color[2]
  frame[at + 1] = color[1]
  frame[at + 2] = color[0]
  frame[at + 3] = 0xff
}

const fill_rect = (frame, width, height, x, y, w, h, color) => {
  const left = Math.max(0, Math.floor(x))
  const top = Math.max(0, Math.floor(y))
  const right = Math.min(width, Math.ceil(x + w))
  const bottom = Math.min(height, Math.ceil(y + h))
  for (let row = top; row < bottom; row++) {
    for (let column = left; column < right; column++) write_pixel(frame, width, column, row, color)
  }
}

const blend_rect = (frame, width, height, x, y, w, h, color, alpha) => {
  const amount = Math.max(0, Math.min(1, Number(alpha) || 0))
  const left = Math.max(0, Math.floor(x))
  const top = Math.max(0, Math.floor(y))
  const right = Math.min(width, Math.ceil(x + w))
  const bottom = Math.min(height, Math.ceil(y + h))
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
  const left = Math.max(0, Math.floor(x))
  const top = Math.max(0, Math.floor(y))
  const right = Math.min(width, Math.ceil(x + w))
  const bottom = Math.min(height, Math.ceil(y + h))
  const span = Math.max(1, right - left - 1)
  for (let column = left; column < right; column++) {
    const color = mix(from, to, (column - left) / span)
    for (let row = top; row < bottom; row++) write_pixel(frame, width, column, row, color)
  }
}

const outline_rect = (frame, width, height, x, y, w, h, thickness, color) => {
  fill_rect(frame, width, height, x, y, w, thickness, color)
  fill_rect(frame, width, height, x, y + h - thickness, w, thickness, color)
  fill_rect(frame, width, height, x, y, thickness, h, color)
  fill_rect(frame, width, height, x + w - thickness, y, thickness, h, color)
}

const radial_glow = (frame, width, height, cx, cy, radius, color, strength) => {
  const r = Math.max(1, radius)
  const left = Math.max(0, Math.floor(cx - r))
  const right = Math.min(width, Math.ceil(cx + r))
  const top = Math.max(0, Math.floor(cy - r))
  const bottom = Math.min(height, Math.ceil(cy + r))
  for (let y = top; y < bottom; y++) {
    const dy = (y - cy) / r
    for (let x = left; x < right; x++) {
      const dx = (x - cx) / r
      const distance = dx * dx + dy * dy
      if (distance >= 1) continue
      const amount = strength * (1 - distance) * (1 - distance)
      const at = (y * width + x) * 4
      frame[at] = Math.min(255, frame[at] + color[2] * amount)
      frame[at + 1] = Math.min(255, frame[at + 1] + color[1] * amount)
      frame[at + 2] = Math.min(255, frame[at + 2] + color[0] * amount)
    }
  }
}

const build_background = (width, height, palette) => {
  const frame = new Uint8Array(width * height * 4)
  const bottom = mix(palette.bg, NAVY, 0.65)
  for (let y = 0; y < height; y++) {
    const color = mix(palette.bg, bottom, height <= 1 ? 0 : y / (height - 1))
    for (let x = 0; x < width; x++) write_pixel(frame, width, x, y, color)
  }
  radial_glow(frame, width, height, width * 0.28, height * 0.1, width * 0.42, palette.accent, 0.16)
  radial_glow(frame, width, height, width * 0.86, height * 0.92, width * 0.3, palette.violet, 0.13)
  return frame
}

const width_of = (face, text, size) =>
  face === null || face === undefined ? bitmap_width(String(text ?? ''), bitmap_scale(size)) : face.width(text, size)

const paint_text = (frame, width, height, face, text, x, y, size, color, limit) => {
  if (text === '') return 0
  if (face === null || face === undefined) {
    return bitmap_text(frame, width, height, text, x, y, bitmap_scale(size), color, limit)
  }
  return face.draw(frame, width, height, text, x, y, size, color, limit)
}

const position_of = (face, run) => {
  if (run.center !== undefined) return Math.max(0, Math.round(run.center - width_of(face, run.text, run.size) / 2))
  if (run.right !== undefined) return Math.max(0, Math.round(run.right - width_of(face, run.text, run.size)))
  return Math.round(run.x)
}

const draw_run = (frame, width, height, palette, face, run) => {
  const color = run.tone === 'button' ? palette.bg : palette[run.tone] ?? palette.text
  const limit = run.limit ?? width
  paint_text(frame, width, height, face, run.text, position_of(face, run), run.y, run.size, color, limit)
}

const draw_mark = (frame, width, height, layout, palette) => {
  const { x, y, size, offset, third } = layout.mark
  const thickness = Math.max(2, layout.ui(1.5))
  outline_rect(frame, width, height, x, y, size, size, thickness, palette.accent)
  outline_rect(frame, width, height, x + offset, y + offset, size, size, thickness, palette.violet)
  const half = Math.round(size * 0.5)
  outline_rect(frame, width, height, x + third, y + third, half, half, thickness, palette.accent)
}

const draw_card = (frame, width, height, layout, palette) => {
  const card = layout.card
  fill_rect(frame, width, height, card.x, card.y, card.width, card.height, palette.panel)
  outline_rect(frame, width, height, card.x, card.y, card.width, card.height, Math.max(1, layout.ui(1)), palette.border)
  const top = Math.max(2, layout.ui(2))
  gradient_rect(frame, width, height, card.x, card.y, card.width, top, palette.accent, palette.violet)
  fill_rect(frame, width, height, layout.rule.x, layout.rule.y, layout.rule.width,
    Math.max(1, layout.ui(1)), palette.border)
}

const draw_button = (frame, width, height, layout, palette) => {
  const button = layout.button
  gradient_rect(frame, width, height, button.x, button.y, button.width, button.height, palette.accent, palette.violet)
  const edge = mix(palette.accent, palette.text, 0.2)
  outline_rect(frame, width, height, button.x, button.y, button.width, button.height,
    Math.max(1, layout.ui(1)), edge)
}

const draw_footer = (frame, width, layout, palette) => {
  const y = layout.footer.y - layout.ui(14)
  const span = layout.footer.right - layout.footer.x
  fill_rect(frame, width, layout.height, layout.footer.x, y, span,
    Math.max(1, layout.ui(1)), palette.border)
}

const draw_status_dot = (frame, width, height, layout, palette, model) => {
  if (String(model.message ?? '') === '') return
  const size = Math.max(4, layout.ui(6))
  const color = palette[model.tone] ?? palette.dim
  const y = layout.rows.status + Math.round(layout.sizes.status * 0.3)
  fill_rect(frame, width, height, layout.inner.left, y, size, size, color)
}

const draw_caret = (frame, width, height, layout, palette, face, model) => {
  if (model.busy || model.menu) return
  const masked = masked_of(model.password).slice(0, layout.dots)
  const x = layout.inner.left + width_of(face, masked, layout.sizes.value) + layout.ui(3)
  const size = layout.sizes.value
  const y = layout.rows.passValue + Math.round(size * 0.18)
  fill_rect(frame, width, height, x, y, Math.max(2, layout.ui(7)),
    Math.max(4, Math.round(size * 0.95)), palette.accent)
}

const draw_menu = (frame, width, height, layout, palette, model) => {
  const menu = layout.menu
  blend_rect(frame, width, height, menu.x + layout.ui(2), menu.y + layout.ui(3),
    menu.width, menu.height, [0, 0, 0], 0.35)
  fill_rect(frame, width, height, menu.x, menu.y, menu.width, menu.height,
    mix(palette.panel, palette.bg, 0.08))
  outline_rect(frame, width, height, menu.x, menu.y, menu.width, menu.height,
    Math.max(1, layout.ui(1)), palette.border)
  gradient_rect(frame, width, height, menu.x, menu.y, menu.width,
    Math.max(2, layout.ui(2)), palette.accent, palette.violet)
  for (let index = 0; index < MENU_ITEMS.length; index++) {
    if (index !== model.menuIndex) continue
    const top = menu.y + menu.pad + menu.label + index * menu.row
    blend_rect(frame, width, height, menu.x + layout.ui(1), top,
      menu.width - layout.ui(2), menu.row, palette.accent, 0.14)
    fill_rect(frame, width, height, menu.x, top, Math.max(2, layout.ui(2)), menu.row, palette.accent)
  }
}

const draw_busy = (frame, width, height, layout, palette, face, runs) => {
  const card = layout.card
  blend_rect(frame, width, height, card.x, card.y, card.width, card.height, palette.bg, 0.45)
  const status = runs.find((entry) => entry.id === 'status')
  if (status !== undefined) draw_run(frame, width, height, palette, face, { ...status, tone: 'warn' })
}

export const create_greeter_painter = ({
  width,
  height,
  scale = 1,
  palette = palette_of({}),
  face = null,
  text = undefined,
}) => {
  const w = Math.max(1, Math.floor(width))
  const h = Math.max(1, Math.floor(height))
  const colors = palette_of(palette)
  const layout = greeter_layout({ width: w, height: h, scale, text })
  const background = build_background(w, h, colors)
  const frame = new Uint8Array(w * h * 4)
  const paint = (model) => {
    frame.set(background)
    draw_mark(frame, w, h, layout, colors)
    draw_card(frame, w, h, layout, colors)
    draw_button(frame, w, h, layout, colors)
    draw_footer(frame, w, layout, colors)
    draw_status_dot(frame, w, h, layout, colors, model)
    const runs = greeter_runs(layout, model)
    const base = runs.filter((entry) => entry.id !== 'menu-label' && entry.id.startsWith('menu:') === false)
    for (const entry of base) draw_run(frame, w, h, colors, face, entry)
    draw_caret(frame, w, h, layout, colors, face, model)
    if (model.menu) {
      draw_menu(frame, w, h, layout, colors, model)
      const menu_runs = runs.filter((entry) => entry.id === 'menu-label' || entry.id.startsWith('menu:'))
      for (const entry of menu_runs) draw_run(frame, w, h, colors, face, entry)
    }
    if (model.busy) draw_busy(frame, w, h, layout, colors, face, runs)
    return frame
  }
  return { frame, layout, paint, palette: colors }
}
