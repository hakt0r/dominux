export const fill_rect = (frame, width, height, x, y, w, h, color) => {
  const left = Math.max(0, Math.round(x)), right = Math.min(width, Math.round(x + w))
  const top = Math.max(0, Math.round(y)), bottom = Math.min(height, Math.round(y + h))
  if (right <= left || bottom <= top) return
  const pixels = new Uint32Array(frame.buffer, frame.byteOffset, width * height)
  const word = (color[2] | (color[1] << 8) | (color[0] << 16) | 0xff000000) >>> 0
  for (let row = top; row < bottom; row += 1) pixels.fill(word, row * width + left, row * width + right)
}
const blend_pixel = (frame, width, height, x, y, color, coverage) => {
  if (x < 0 || y < 0 || x >= width || y >= height || coverage <= 0) return
  const at = (Math.round(y) * width + Math.round(x)) * 4, keep = 1 - Math.min(1, coverage)
  frame[at] = Math.round(frame[at] * keep + color[2] * (1 - keep))
  frame[at + 1] = Math.round(frame[at + 1] * keep + color[1] * (1 - keep))
  frame[at + 2] = Math.round(frame[at + 2] * keep + color[0] * (1 - keep))
  frame[at + 3] = 0xff
}
const corner_inset = (local, height, radius) => {
  if (local >= radius && local < height - radius) return 0
  const center = local < radius ? radius - local - 0.5 : local - (height - radius) + 0.5
  return radius - Math.sqrt(Math.max(0, radius * radius - center * center))
}
export const fill_round_rect = (frame, width, height, x, y, w, h, radius, color) => {
  if (w <= 0 || h <= 0) return
  const r = Math.max(0, Math.min(radius, Math.floor(w / 2), Math.floor(h / 2)))
  if (r === 0) return fill_rect(frame, width, height, x, y, w, h, color)
  const top = Math.max(0, Math.floor(y)), bottom = Math.min(height, Math.ceil(y + h))
  for (let row = top; row < bottom; row += 1) {
    const inset = corner_inset(row + 0.5 - y, h, r)
    const left = x + inset, right = x + w - inset
    if (right <= left) continue
    const start = Math.ceil(left), end = Math.floor(right)
    if (end > start) fill_rect(frame, width, height, start, row, end - start, 1, color)
    if (start > left) blend_pixel(frame, width, height, start - 1, row, color, start - left)
    if (end < right) blend_pixel(frame, width, height, end, row, color, right - end)
  }
}
export const fill_box = (frame, width, height, x, y, w, h, radius, background, border, line) => {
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
  )
}
