// icon — IconPixmap is `a(iiay)` of network-order ARGB32 words, one word per
// pixel, scanned left to right and top to bottom. The bar wants straight RGBA,
// at most 22 px on the long side.

export const FALLBACK_GLYPH = '󰐃'
export const TARGET_SIZE = 22

const BYTES_PER_PIXEL = 4

const bytes_of = (data) => (data instanceof Uint8Array ? data : Uint8Array.from(data ?? []))

export const decode_pixmap = (pixmap) => {
  if (!Array.isArray(pixmap) || pixmap.length < 3) return null
  const [width, height, raw] = pixmap
  if (!(width > 0) || !(height > 0)) return null
  const data = bytes_of(raw)
  if (data.length < width * height * BYTES_PER_PIXEL) return null
  return { width, height, rgba: to_rgba(data, width * height) }
}

const to_rgba = (data, pixels) => {
  const rgba = new Uint8Array(pixels * BYTES_PER_PIXEL)
  for (let index = 0; index < pixels; index += 1) {
    const at = index * BYTES_PER_PIXEL
    rgba[at] = data[at + 1]
    rgba[at + 1] = data[at + 2]
    rgba[at + 2] = data[at + 3]
    rgba[at + 3] = data[at]
  }
  return rgba
}

const long_side = (icon) => Math.max(icon.width, icon.height)

const distance = (icon, target) => Math.abs(long_side(icon) - target)

export const nearest_pixmap = (pixmaps, target = TARGET_SIZE) => {
  if (!Array.isArray(pixmaps)) return null
  const decoded = pixmaps.map(decode_pixmap).filter((icon) => icon !== null)
  if (decoded.length === 0) return null
  return decoded.reduce((best, icon) => (distance(icon, target) < distance(best, target) ? icon : best))
}

const box_of = (start, end, source, scale) => {
  const first = Math.floor(start * scale)
  const last = Math.max(first + 1, Math.floor(end * scale))
  return [first, Math.min(last, source)]
}

const premultiply_sum = (icon, x_range, y_range) => {
  const { width, rgba } = icon
  const sum = { r: 0, g: 0, b: 0, a: 0 }
  for (let y = y_range[0]; y < y_range[1]; y += 1) {
    for (let x = x_range[0]; x < x_range[1]; x += 1) {
      const at = (y * width + x) * BYTES_PER_PIXEL
      const alpha = rgba[at + 3]
      sum.r += rgba[at] * alpha
      sum.g += rgba[at + 1] * alpha
      sum.b += rgba[at + 2] * alpha
      sum.a += alpha
    }
  }
  return sum
}

const write_box = (rgba, at, sum, count) => {
  if (sum.a === 0) return
  rgba[at] = Math.round(sum.r / sum.a)
  rgba[at + 1] = Math.round(sum.g / sum.a)
  rgba[at + 2] = Math.round(sum.b / sum.a)
  rgba[at + 3] = Math.round(sum.a / count)
}

export const scale_down = (icon, max = TARGET_SIZE) => {
  const largest = long_side(icon)
  if (largest <= max) return icon
  const width = Math.max(1, Math.round((icon.width * max) / largest))
  const height = Math.max(1, Math.round((icon.height * max) / largest))
  const rgba = new Uint8Array(width * height * BYTES_PER_PIXEL)
  const x_scale = icon.width / width
  const y_scale = icon.height / height
  for (let y = 0; y < height; y += 1) {
    const y_range = box_of(y, y + 1, icon.height, y_scale)
    for (let x = 0; x < width; x += 1) {
      const x_range = box_of(x, x + 1, icon.width, x_scale)
      const sum = premultiply_sum(icon, x_range, y_range)
      const count = (x_range[1] - x_range[0]) * (y_range[1] - y_range[0])
      write_box(rgba, (y * width + x) * BYTES_PER_PIXEL, sum, count)
    }
  }
  return { width, height, rgba }
}

export const decode_icon = (pixmaps, target = TARGET_SIZE) => {
  const icon = nearest_pixmap(pixmaps, target)
  return icon === null ? null : scale_down(icon, target)
}

