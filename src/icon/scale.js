const BYTES_PER_PIXEL = 4
const DEFAULT_HEIGHT = 24
const DEFAULT_MILLI = 1000
const DEFAULT_PAD = 8
const DEFAULT_TARGET = 22
const DEFAULT_MIN = 12
const DEFAULT_MAX_SIDE = 512
const DEFAULT_MAX_PIXELS = 1_000_000
const MIN_RATIO = 0.1
const MAX_RATIO = 8

export const MAX_SOURCE_SIDE = DEFAULT_MAX_SIDE
export const MAX_PIXELS = DEFAULT_MAX_PIXELS
export const TARGET_SIZE = DEFAULT_TARGET

const the_number = (value, fallback) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

const clamp = (value, low, high) => Math.max(low, Math.min(high, value))

const bytes_of = (data) => (data instanceof Uint8Array ? data : Uint8Array.from(data ?? []))

export const target_metrics = ({
  height = DEFAULT_HEIGHT,
  milli = DEFAULT_MILLI,
  pad = DEFAULT_PAD,
  min = DEFAULT_MIN,
  max = DEFAULT_MAX_SIDE,
} = {}) => {
  const ratio = clamp(the_number(milli, DEFAULT_MILLI) / DEFAULT_MILLI, MIN_RATIO, MAX_RATIO)
  const room = Math.max(1, the_number(height, DEFAULT_HEIGHT) - the_number(pad, DEFAULT_PAD))
  const low = Math.max(1, Math.round(the_number(min, DEFAULT_MIN)))
  const high = Math.max(low, Math.round(the_number(max, DEFAULT_MAX_SIDE)))
  const size = clamp(Math.round(room * ratio), low, high)
  return Object.freeze({
    size,
    height: the_number(height, DEFAULT_HEIGHT),
    pad: the_number(pad, DEFAULT_PAD),
    milli: Math.round(ratio * DEFAULT_MILLI),
    ratio,
  })
}

export const target_size = (options = {}) => target_metrics(options).size

export const decode_pixmap = (pixmap, { max_side = DEFAULT_MAX_SIDE, max_pixels = DEFAULT_MAX_PIXELS } = {}) => {
  if (!Array.isArray(pixmap) || pixmap.length < 3) return null
  const [width, height, raw] = pixmap
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return null
  if (width > max_side || height > max_side || width * height > max_pixels) return null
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

export const nearest_pixmap = (pixmaps, target = DEFAULT_TARGET, options = {}) => {
  if (!Array.isArray(pixmaps) || !(target > 0)) return null
  const decoded = pixmaps.map((pixmap) => decode_pixmap(pixmap, options)).filter((icon) => icon !== null)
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

export const scale_down = (icon, max = DEFAULT_TARGET) => {
  if (icon === null || icon === undefined || !(icon.width > 0) || !(icon.height > 0)) return null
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

export const decode_icon = (pixmaps, target = DEFAULT_TARGET, options = {}) => {
  if (!(target > 0)) return null
  const icon = nearest_pixmap(pixmaps, target, options)
  return icon === null ? null : scale_down(icon, target)
}

export const tint_icon = (icon, color = [255, 255, 255]) => {
  if (icon === null || icon === undefined || !(icon.width > 0) || !(icon.height > 0)) return null
  const [red, green, blue] = color
  const rgba = new Uint8Array(icon.width * icon.height * BYTES_PER_PIXEL)
  for (let at = 0; at < rgba.length; at += BYTES_PER_PIXEL) {
    rgba[at] = red
    rgba[at + 1] = green
    rgba[at + 2] = blue
    rgba[at + 3] = icon.rgba[at + 3]
  }
  return { width: icon.width, height: icon.height, rgba }
}
