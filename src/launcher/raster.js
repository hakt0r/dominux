const OPAQUE = 255
const component = (value, alpha) => Math.round((value * alpha) / OPAQUE)
export const fill_rect = (frame, width, height, x, y, w, h, color, alpha = OPAQUE) => {
  const left = Math.max(0, Math.round(x)), right = Math.min(width, Math.round(x + w))
  const top = Math.max(0, Math.round(y)), bottom = Math.min(height, Math.round(y + h))
  const channel = Math.max(0, Math.min(OPAQUE, Math.round(alpha)))
  if (right <= left || bottom <= top || channel === 0) return
  const pixels = new Uint32Array(frame.buffer, frame.byteOffset, width * height)
  const word = (component(color[2], channel) | (component(color[1], channel) << 8) |
    (component(color[0], channel) << 16) | (channel << 24)) >>> 0
  for (let row = top; row < bottom; row += 1) pixels.fill(word, row * width + left, row * width + right)
}
const blend_pixel = (frame, width, height, x, y, color, alpha, coverage) => {
  if (x < 0 || y < 0 || x >= width || y >= height || coverage <= 0 || alpha <= 0) return
  const at = (Math.round(y) * width + Math.round(x)) * 4
  const source = Math.min(1, coverage) * Math.max(0, Math.min(OPAQUE, alpha)) / OPAQUE
  const keep = 1 - source
  frame[at] = Math.round(color[2] * source + frame[at] * keep)
  frame[at + 1] = Math.round(color[1] * source + frame[at + 1] * keep)
  frame[at + 2] = Math.round(color[0] * source + frame[at + 2] * keep)
  frame[at + 3] = Math.round(OPAQUE * source + frame[at + 3] * keep)
}
const corner_inset = (local, height, radius) => {
  if (local >= radius && local < height - radius) return 0
  const center = local < radius ? radius - local - 0.5 : local - (height - radius) + 0.5
  return radius - Math.sqrt(Math.max(0, radius * radius - center * center))
}
export const fill_round_rect = (frame, width, height, x, y, w, h, radius, color, alpha = OPAQUE) => {
  if (w <= 0 || h <= 0) return
  const r = Math.max(0, Math.min(radius, Math.floor(w / 2), Math.floor(h / 2)))
  if (r === 0) return fill_rect(frame, width, height, x, y, w, h, color, alpha)
  const top = Math.max(0, Math.floor(y)), bottom = Math.min(height, Math.ceil(y + h))
  for (let row = top; row < bottom; row += 1) {
    const inset = corner_inset(row + 0.5 - y, h, r)
    const left = x + inset, right = x + w - inset
    if (right <= left) continue
    const start = Math.ceil(left), end = Math.floor(right)
    if (end > start) fill_rect(frame, width, height, start, row, end - start, 1, color, alpha)
    if (start > left) blend_pixel(frame, width, height, start - 1, row, color, alpha, start - left)
    if (end < right) blend_pixel(frame, width, height, end, row, color, alpha, right - end)
  }
}
export const fill_box = (
  frame,
  width,
  height,
  x,
  y,
  w,
  h,
  radius,
  background,
  border,
  line,
  background_alpha = OPAQUE,
) => {
  fill_round_rect(frame, width, height, x, y, w, h, radius, border)
  fill_round_rect(
    frame,
    width,
    height,
    x + line,
    y + line,
    w - line * 2,
    h - line * 2,
    Math.max(0, radius - line),
    background,
    background_alpha,
  )
}
